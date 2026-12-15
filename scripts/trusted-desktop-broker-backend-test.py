import asyncio
import http.server
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server" / "src"))
import index  # noqa: E402
import coding_websocket  # noqa: E402


def reserve_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start_synchronization_server():
    class SynchronizationHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            encoded = json.dumps({"ready": True}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            encoded = json.dumps({"synchronized": True, "projects": []}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def log_message(self, *_args):
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SynchronizationHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


class TrustedDesktopBrokerBackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.original_browser_access = os.environ.get("AI_CODING_BROWSER_ACCESS")
        os.environ["AI_CODING_BROWSER_ACCESS"] = "1"
        self.temp_dir = tempfile.TemporaryDirectory(prefix="trusted-broker-backend-")
        self.project_root = Path(self.temp_dir.name).resolve()
        self.original_project_state_path = coding_websocket._backend_project_state_path
        coding_websocket._backend_project_state_path = self.project_root / "backend-project-state.json"
        index.set_backend_project_state(str(self.project_root))
        index._trusted_desktop_broker_state = {"endpoint": None, "projects": []}
        self.origin = next(origin for origin in index.TRUSTED_RENDERER_ORIGINS if origin != "null")
        self.browser_session_id = str(uuid.uuid4())
        transport = httpx.ASGITransport(app=index.app, client=("127.0.0.1", 54321))
        self.client = httpx.AsyncClient(
            transport=transport,
            base_url=f"http://127.0.0.1:{reserve_port()}",
        )

    async def asyncTearDown(self):
        await self.client.aclose()
        if self.original_browser_access is None:
            os.environ.pop("AI_CODING_BROWSER_ACCESS", None)
        else:
            os.environ["AI_CODING_BROWSER_ACCESS"] = self.original_browser_access
        index._trusted_desktop_broker_state = {"endpoint": None, "projects": []}
        index.set_backend_project_state(None)
        coding_websocket._backend_project_state_path = self.original_project_state_path
        self.temp_dir.cleanup()

    async def test_attached_project_state_survives_backend_restart(self):
        index.set_backend_project_state(str(self.project_root))
        self.assertTrue(coding_websocket._backend_project_state_path.is_file())
        coding_websocket._backend_project_state_path.write_text(
            json.dumps({"projectRoot": str(self.project_root), "updatedAt": 0}),
            encoding="utf-8",
        )
        coding_websocket._active_backend_project.update({
            "projectRoot": None,
            "status": "PROJECT_NOT_ATTACHED",
            "updatedAt": 0,
        })
        coding_websocket._restore_backend_project_state()
        self.assertIsNone(
            coding_websocket._active_backend_project["projectRoot"],
            "Legacy persisted paths without trusted-app provenance must not restore as authorization.",
        )
        index.set_backend_project_state(str(self.project_root))
        coding_websocket._active_backend_project.update({
            "projectRoot": None,
            "status": "PROJECT_NOT_ATTACHED",
            "updatedAt": 0,
        })
        coding_websocket._restore_backend_project_state()
        restored = index.get_backend_project_state()
        self.assertEqual(restored["status"], "PROJECT_ATTACHED")
        self.assertEqual(restored["projectRoot"], str(self.project_root))

    async def test_registry_is_authenticated_and_discovery_is_root_scoped(self):
        project_id = str(uuid.uuid4())
        normalized_root = str(self.project_root).replace("\\", "/")
        if sys.platform == "win32":
            normalized_root = normalized_root.lower()
        root_hash = hashlib.sha256(normalized_root.encode("utf-8")).hexdigest()
        synchronization_server, synchronization_thread = start_synchronization_server()
        endpoint = f"http://127.0.0.1:{synchronization_server.server_address[1]}"
        registration = {
            "endpoint": endpoint,
            "projects": [{"projectId": project_id, "rootHash": root_hash}],
        }

        unauthorized = await self.client.post(
            "/api/coding/broker/register",
            json=registration,
        )
        self.assertEqual(unauthorized.status_code, 401)

        raw_path_registry = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "endpoint": endpoint,
                "projects": [{"projectId": project_id, "root": str(self.project_root)}],
            },
        )
        self.assertEqual(raw_path_registry.status_code, 400)

        registered = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=registration,
        )
        self.assertEqual(registered.status_code, 200, registered.text)
        self.assertEqual(registered.json()["projectCount"], 1)

        browser_headers = {
            "Origin": self.origin,
            "X-Coding-Browser-Session": self.browser_session_id,
        }
        preflight = await self.client.options(
            "/api/coding/project-attach",
            headers={
                "Origin": self.origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,x-coding-browser-session",
            },
        )
        self.assertEqual(preflight.status_code, 200, preflight.text)
        self.assertIn(
            "x-coding-browser-session",
            preflight.headers.get("access-control-allow-headers", "").lower(),
        )
        unbound_headers = {
            "Origin": self.origin,
            "X-Coding-Browser-Session": str(uuid.uuid4()),
        }
        displayed_only = await self.client.get("/api/coding/project-state", headers=unbound_headers)
        self.assertEqual(displayed_only.status_code, 200, displayed_only.text)
        self.assertEqual(displayed_only.json()["status"], "PROJECT_NOT_ATTACHED")
        self.assertIsNone(displayed_only.json()["projectRoot"])
        unattached_preflight = await self.client.get(
            "/api/coding/acceptance-preflight",
            headers=unbound_headers,
        )
        self.assertEqual(unattached_preflight.status_code, 200, unattached_preflight.text)
        self.assertFalse(unattached_preflight.json()["projectAttached"])
        attached = await self.client.post(
            "/api/coding/project-attach",
            headers=browser_headers,
            json={"projectRoot": str(self.project_root)},
        )
        self.assertEqual(attached.status_code, 200, attached.text)
        discovered = await self.client.get(
            "/api/coding/broker",
            headers=browser_headers,
        )
        self.assertEqual(discovered.status_code, 200, discovered.text)
        self.assertEqual(discovered.json(), {
            "projects": [{"projectId": project_id}],
        })
        readiness = await self.client.get(
            "/api/coding/acceptance-preflight",
            headers=browser_headers,
        )
        self.assertTrue(readiness.json()["projectAttached"])
        self.assertEqual(readiness.json()["projectStatus"], "PROJECT_ATTACHED")
        self.assertEqual(readiness.json()["projectRoot"], str(self.project_root))
        self.assertEqual(readiness.json()["projectIdentity"], "BROKER_VERIFIED")
        visible_file = self.project_root / "explorer-visible.txt"
        visible_file.write_text("authorized preview\n", encoding="utf-8")
        listing = await self.client.get("/api/coding/list-directory", headers=browser_headers)
        visible_entry = next(entry for entry in listing.json() if entry["name"] == visible_file.name)
        self.assertEqual(visible_entry["size"], visible_file.stat().st_size)
        preview = await self.client.get(
            "/api/coding/read-file",
            params={"path": visible_file.name},
            headers=browser_headers,
        )
        self.assertEqual(preview.json()["content"], "authorized preview\n")
        self.assertNotIn(endpoint, discovered.text)
        self.assertNotIn(str(self.project_root), discovered.text)
        if index.CODING_MUTATION_HANDSHAKE_SECRET:
            self.assertNotIn(index.CODING_MUTATION_HANDSHAKE_SECRET, discovered.text)

        other_project = self.project_root / "unregistered"
        other_project.mkdir()
        index.set_backend_project_state(str(other_project))
        still_authorized = await self.client.get(
            "/api/coding/broker",
            headers=browser_headers,
        )
        self.assertEqual(still_authorized.status_code, 200, still_authorized.text)
        self.assertEqual(still_authorized.json(), {"projects": [{"projectId": project_id}]})
        unauthorized_attach = await self.client.post(
            "/api/coding/project-attach",
            headers=browser_headers,
            json={"projectRoot": str(other_project)},
        )
        self.assertEqual(unauthorized_attach.status_code, 403)
        self.assertEqual(unauthorized_attach.json()["detail"]["code"], "BROKER_PROJECT_UNAUTHORIZED")
        self.assertEqual(index.get_backend_project_state()["projectRoot"], str(other_project))
        state = await self.client.get("/api/coding/project-state", headers=browser_headers)
        self.assertEqual(state.json()["projectRoot"], str(self.project_root))
        synchronization_server.shutdown()
        synchronization_server.server_close()
        synchronization_thread.join(timeout=2)

    async def test_discovery_recovers_after_backend_registry_reset(self):
        project_id = str(uuid.uuid4())
        normalized_root = str(self.project_root).replace("\\", "/")
        if sys.platform == "win32":
            normalized_root = normalized_root.lower()
        root_hash = hashlib.sha256(normalized_root.encode("utf-8")).hexdigest()
        synchronization_server, synchronization_thread = start_synchronization_server()
        registration = {
            "endpoint": f"http://127.0.0.1:{synchronization_server.server_address[1]}",
            "projects": [{"projectId": project_id, "rootHash": root_hash}],
        }
        registered = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=registration,
        )
        self.assertEqual(registered.status_code, 200, registered.text)
        browser_headers = {
            "Origin": self.origin,
            "X-Coding-Browser-Session": self.browser_session_id,
        }
        attached = await self.client.post(
            "/api/coding/project-attach",
            headers=browser_headers,
            json={"projectRoot": str(self.project_root)},
        )
        self.assertEqual(attached.status_code, 200, attached.text)

        current_broker_state = index._trusted_desktop_broker_state
        index._trusted_desktop_broker_state = {
            "endpoint": None,
            "projects": [],
            "sessions": {},
            "browserSessions": current_broker_state.get("browserSessions", {}),
        }

        async def simulate_desktop_reconciliation():
            await asyncio.sleep(0.05)
            return await self.client.post(
                "/api/coding/broker/register",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json=registration,
            )

        reconciliation = asyncio.create_task(simulate_desktop_reconciliation())
        discovered = None
        for _ in range(20):
            discovered = await self.client.get(
                "/api/coding/broker",
                headers=browser_headers,
            )
            if discovered.status_code == 200:
                break
            self.assertIn(discovered.status_code, {403, 503}, discovered.text)
            await asyncio.sleep(0.01)
        sync_result = await reconciliation
        self.assertEqual(sync_result.status_code, 200, sync_result.text)
        self.assertIsNotNone(discovered)
        self.assertEqual(discovered.status_code, 200, discovered.text)
        self.assertEqual(discovered.json(), {"projects": [{"projectId": project_id}]})
        synchronization_server.shutdown()
        synchronization_server.server_close()
        synchronization_thread.join(timeout=2)

    async def test_multi_project_switch_and_revocation(self):
        project_a = self.project_root
        project_b = Path(tempfile.mkdtemp(prefix="trusted-broker-b-"))
        project_c = Path(tempfile.mkdtemp(prefix="trusted-broker-c-"))
        try:
            def root_hash_for(p: Path) -> str:
                norm = str(p.resolve()).replace("\\", "/")
                if sys.platform == "win32":
                    norm = norm.lower()
                return hashlib.sha256(norm.encode("utf-8")).hexdigest()

            id_a = str(uuid.uuid4())
            id_b = str(uuid.uuid4())
            hash_a = root_hash_for(project_a)
            hash_b = root_hash_for(project_b)
            synchronization_server, synchronization_thread = start_synchronization_server()
            endpoint = f"http://127.0.0.1:{synchronization_server.server_address[1]}"
            try:
                # Desktop registers both A and B
                reg = await self.client.post(
                    "/api/coding/broker/register",
                    headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                    json={
                        "endpoint": endpoint,
                        "projects": [
                            {"projectId": id_a, "rootHash": hash_a},
                            {"projectId": id_b, "rootHash": hash_b},
                        ],
                    },
                )
                self.assertEqual(reg.status_code, 200, reg.text)
                self.assertEqual(reg.json()["projectCount"], 2)

                browser_headers = {
                    "Origin": self.origin,
                    "X-Coding-Browser-Session": self.browser_session_id,
                }
                # Browser attaches B, then switches back to A
                attach_b = await self.client.post(
                    "/api/coding/project-attach",
                    headers=browser_headers,
                    json={"projectRoot": str(project_b)},
                )
                self.assertEqual(attach_b.status_code, 200, attach_b.text)
                attach_a = await self.client.post(
                    "/api/coding/project-attach",
                    headers=browser_headers,
                    json={"projectRoot": str(project_a)},
                )
                self.assertEqual(attach_a.status_code, 200, attach_a.text)

                # Unauthorized C remains rejected with 403 BROKER_PROJECT_UNAUTHORIZED
                attach_c = await self.client.post(
                    "/api/coding/project-attach",
                    headers=browser_headers,
                    json={"projectRoot": str(project_c)},
                )
                self.assertEqual(attach_c.status_code, 403)
                self.assertEqual(attach_c.json()["detail"]["code"], "BROKER_PROJECT_UNAUTHORIZED")

                # Explicit revocation of A (only B published) rejects A and keeps B
                revoked = await self.client.post(
                    "/api/coding/broker/register",
                    headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                    json={
                        "endpoint": endpoint,
                        "projects": [{"projectId": id_b, "rootHash": hash_b}],
                    },
                )
                self.assertEqual(revoked.status_code, 200, revoked.text)
                attach_a_revoked = await self.client.post(
                    "/api/coding/project-attach",
                    headers=browser_headers,
                    json={"projectRoot": str(project_a)},
                )
                self.assertEqual(attach_a_revoked.status_code, 403)
                self.assertEqual(attach_a_revoked.json()["detail"]["code"], "BROKER_PROJECT_UNAUTHORIZED")
                refreshed_state = await self.client.get(
                    "/api/coding/project-state",
                    headers=browser_headers,
                )
                self.assertEqual(refreshed_state.status_code, 200, refreshed_state.text)
                self.assertEqual(refreshed_state.json()["status"], "PROJECT_NOT_ATTACHED")
                self.assertEqual(refreshed_state.json()["registeredProjects"], [str(project_b)])
            finally:
                synchronization_server.shutdown()
                synchronization_server.server_close()
                synchronization_thread.join(timeout=2)
        finally:
            shutil.rmtree(project_b, ignore_errors=True)
            shutil.rmtree(project_c, ignore_errors=True)

    async def test_discovery_rejects_untrusted_renderer_and_non_loopback_endpoint(self):
        project_id = str(uuid.uuid4())
        normalized_root = str(self.project_root).replace("\\", "/")
        if sys.platform == "win32":
            normalized_root = normalized_root.lower()
        root_hash = hashlib.sha256(normalized_root.encode("utf-8")).hexdigest()
        synchronization_server, synchronization_thread = start_synchronization_server()
        registered = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "endpoint": f"http://127.0.0.1:{synchronization_server.server_address[1]}",
                "projects": [{"projectId": project_id, "rootHash": root_hash}],
            },
        )
        self.assertEqual(registered.status_code, 200, registered.text)
        preflight = await self.client.options(
            "/api/coding/project-attach",
            headers={
                "Origin": self.origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,x-coding-browser-session,x-coding-mutation-proof",
            },
        )
        self.assertEqual(preflight.status_code, 200, preflight.text)
        self.assertIn(
            "x-coding-browser-session",
            preflight.headers.get("access-control-allow-headers", "").lower(),
        )
        self.assertIn(
            "x-coding-mutation-proof",
            preflight.headers.get("access-control-allow-headers", "").lower(),
        )
        attached = await self.client.post(
            "/api/coding/project-attach",
            headers={
                "Origin": self.origin,
                "X-Coding-Browser-Session": self.browser_session_id,
            },
            json={"projectRoot": str(self.project_root)},
        )
        self.assertEqual(attached.status_code, 200, attached.text)
        invalid_endpoint = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "endpoint": f"http://example.invalid:{reserve_port()}",
                "projects": [],
            },
        )
        self.assertEqual(invalid_endpoint.status_code, 400)

        denied = await self.client.get(
            "/api/coding/broker",
            headers={"Origin": "http://untrusted.invalid"},
        )
        self.assertEqual(denied.status_code, 401)
        synchronization_server.shutdown()
        synchronization_server.server_close()
        synchronization_thread.join(timeout=2)

    async def test_browser_sessions_keep_distinct_roots_and_reject_stale_leases(self):
        project_a = self.project_root / "project-a"
        project_b = self.project_root / "project-b"
        project_a.mkdir()
        project_b.mkdir()
        project_a_id = str(uuid.uuid4())
        project_b_id = str(uuid.uuid4())
        project_hashes = []
        for root in (project_a, project_b):
            normalized = str(root.resolve()).replace("\\", "/")
            if sys.platform == "win32":
                normalized = normalized.lower()
            project_hashes.append(hashlib.sha256(normalized.encode("utf-8")).hexdigest())
        lease_id = str(uuid.uuid4())
        lease_token = uuid.uuid4().hex

        class BrokerHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self._respond(200, {"ready": True})

            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
                if self.path == "/v1/sessions":
                    self._respond(201, {
                        "brokerSessionId": lease_id,
                        "sessionLeaseToken": lease_token,
                        "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
                    })
                elif self.path == "/v1/workflows":
                    self._respond(200, {"outcome": "SUCCESS", "filesModified": []})
                else:
                    self._respond(200, {"synchronized": True, "projects": []})

            def _respond(self, status, payload):
                encoded = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, *_args):
                return

        upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), BrokerHandler)
        thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        try:
            registered = await self.client.post(
                "/api/coding/broker/register",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={
                    "endpoint": f"http://127.0.0.1:{upstream.server_address[1]}",
                    "projects": [
                        {"projectId": project_a_id, "rootHash": project_hashes[0]},
                        {"projectId": project_b_id, "rootHash": project_hashes[1]},
                    ],
                },
            )
            self.assertEqual(registered.status_code, 200, registered.text)
            session_a = {"Origin": self.origin, "X-Coding-Browser-Session": self.browser_session_id}
            session_b = {"Origin": self.origin, "X-Coding-Browser-Session": str(uuid.uuid4())}
            attach_a = await self.client.post(
                "/api/coding/project-attach",
                headers=session_a,
                json={"projectRoot": str(project_a)},
            )
            attach_b = await self.client.post(
                "/api/coding/project-attach",
                headers=session_b,
                json={"projectRoot": str(project_b)},
            )
            self.assertEqual(attach_a.status_code, 200, attach_a.text)
            self.assertEqual(attach_b.status_code, 200, attach_b.text)

            state_a = await self.client.get("/api/coding/project-state", headers=session_a)
            state_b = await self.client.get("/api/coding/project-state", headers=session_b)
            self.assertEqual(state_a.json()["projectRoot"], str(project_a))
            self.assertEqual(state_b.json()["projectRoot"], str(project_b))
            discovery_a = await self.client.get("/api/coding/broker", headers=session_a)
            discovery_b = await self.client.get("/api/coding/broker", headers=session_b)
            self.assertEqual(discovery_a.json(), {"projects": [{"projectId": project_a_id}]})
            self.assertEqual(discovery_b.json(), {"projects": [{"projectId": project_b_id}]})
            missing_session = await self.client.get(
                "/api/coding/broker",
                headers={"Origin": self.origin},
            )
            self.assertEqual(missing_session.status_code, 403, missing_session.text)

            lease = await self.client.post(
                "/api/coding/broker/sessions",
                headers=session_a,
                json={"projectId": project_a_id},
            )
            self.assertEqual(lease.status_code, 201, lease.text)
            switched = await self.client.post(
                "/api/coding/project-attach",
                headers=session_a,
                json={"projectRoot": str(project_b)},
            )
            self.assertEqual(switched.status_code, 200, switched.text)
            stale_workflow = await self.client.post(
                "/api/coding/broker/workflows",
                headers=session_a,
                json={
                    "brokerSessionId": lease_id,
                    "sessionLeaseToken": lease_token,
                    "userRequest": "stale lease test",
                    "scope": ".",
                    "executionMode": "inline_review",
                },
            )
            self.assertEqual(stale_workflow.status_code, 409, stale_workflow.text)
            self.assertEqual(stale_workflow.json()["detail"]["code"], "BROKER_PROJECT_UNAUTHORIZED")
            state_b_after_switch = await self.client.get("/api/coding/project-state", headers=session_b)
            self.assertEqual(state_b_after_switch.json()["projectRoot"], str(project_b))
            upstream.shutdown()
            unavailable = await self.client.get("/api/coding/broker", headers=session_b)
            self.assertEqual(unavailable.status_code, 503, unavailable.text)
            self.assertEqual(unavailable.json()["detail"]["code"], "BROKER_UNAVAILABLE")
        finally:
            upstream.shutdown()
            upstream.server_close()
            thread.join(timeout=2)

    async def test_proxy_forwards_only_attached_opaque_project_sessions(self):
        project_id = str(uuid.uuid4())
        normalized_root = str(self.project_root).replace("\\", "/")
        if sys.platform == "win32":
            normalized_root = normalized_root.lower()
        root_hash = hashlib.sha256(normalized_root.encode("utf-8")).hexdigest()
        broker_session_id = str(uuid.uuid4())
        lease_token = uuid.uuid4().hex
        second_browser_session_id = str(uuid.uuid4())
        forwarded = []

        class BrokerHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                encoded = json.dumps({"ready": True}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
                forwarded.append((self.path, payload, self.headers.get("Origin")))
                if self.path == "/v1/sessions":
                    status = 201
                    response = {
                        "brokerSessionId": broker_session_id,
                        "sessionLeaseToken": lease_token,
                        "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
                    }
                elif self.path == "/v1/sessions/heartbeat":
                    status = 200
                    response = {
                        "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
                    }
                elif self.path == "/v1/workflows":
                    status = 200
                    response = {"outcome": "SUCCESS", "filesModified": []}
                else:
                    status = 200
                    response = {"released": True, "cancellationAccepted": True}
                encoded = json.dumps(response).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, *_args):
                return

        upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), BrokerHandler)
        thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        endpoint = f"http://127.0.0.1:{upstream.server_address[1]}"
        try:
            registered = await self.client.post(
                "/api/coding/broker/register",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={
                    "endpoint": endpoint,
                    "projects": [{"projectId": project_id, "rootHash": root_hash}],
                },
            )
            self.assertEqual(registered.status_code, 200, registered.text)

            restored_session_headers = {
                "Origin": self.origin,
                "X-Coding-Browser-Session": self.browser_session_id,
            }
            attached = await self.client.post(
                "/api/coding/project-attach",
                headers=restored_session_headers,
                json={"projectRoot": str(self.project_root)},
            )
            self.assertEqual(attached.status_code, 200, attached.text)
            second_attached = await self.client.post(
                "/api/coding/project-attach",
                headers={
                    "Origin": self.origin,
                    "X-Coding-Browser-Session": second_browser_session_id,
                },
                json={"projectRoot": str(self.project_root)},
            )
            self.assertEqual(second_attached.status_code, 200, second_attached.text)
            state = await self.client.get(
                "/api/coding/project-state",
                headers=restored_session_headers,
            )
            self.assertEqual(state.status_code, 200, state.text)
            self.assertEqual(state.json()["status"], "PROJECT_ATTACHED")
            self.assertEqual(
                index._trusted_desktop_broker_state["browserSessions"][self.browser_session_id]["rootHash"],
                root_hash,
                "The browser session should be bound only after the trusted broker authorizes its workspace.",
            )
            attached_again = await self.client.post(
                "/api/coding/project-attach",
                headers=restored_session_headers,
                json={"projectRoot": str(self.project_root)},
            )
            self.assertEqual(attached_again.status_code, 200, attached_again.text)
            self.assertEqual(attached_again.json()["status"], "PROJECT_ATTACHED")
            self.assertEqual(
                index._trusted_desktop_broker_state["browserSessions"][self.browser_session_id]["rootHash"],
                root_hash,
                "Project attach and restored project-state must bind the same browser identity.",
            )

            lease_response = await self.client.post(
                "/api/coding/broker/sessions",
                headers=restored_session_headers,
                json={"projectId": project_id},
            )
            self.assertEqual(lease_response.status_code, 201, lease_response.text)
            lease = lease_response.json()
            self.assertEqual(lease["brokerSessionId"], broker_session_id)
            heartbeat = await self.client.post(
                "/api/coding/broker/sessions/heartbeat",
                headers=restored_session_headers,
                json={"brokerSessionId": broker_session_id, "sessionLeaseToken": lease_token},
            )
            self.assertEqual(heartbeat.status_code, 200, heartbeat.text)
            self.assertIn("expiresAt", heartbeat.json())
            unknown_session = await self.client.post(
                "/api/coding/broker/workflows",
                headers=restored_session_headers,
                json={
                    "brokerSessionId": str(uuid.uuid4()),
                    "sessionLeaseToken": lease_token,
                    "userRequest": "unknown lease",
                    "scope": ".",
                    "executionMode": "inline_review",
                },
            )
            self.assertEqual(unknown_session.status_code, 403)
            self.assertEqual(unknown_session.json()["detail"]["code"], "BROKER_SESSION_UNAUTHORIZED")
            expired_session_id = str(uuid.uuid4())
            index._trusted_desktop_broker_state["sessions"][expired_session_id] = {
                "projectId": project_id,
                "expiresAt": time.time() - 1,
                "browserSessionId": self.browser_session_id,
            }
            expired = await self.client.post(
                "/api/coding/broker/workflows",
                headers=restored_session_headers,
                json={
                    "brokerSessionId": expired_session_id,
                    "sessionLeaseToken": lease_token,
                    "userRequest": "expired lease",
                    "scope": ".",
                    "executionMode": "inline_review",
                },
            )
            self.assertEqual(expired.status_code, 403)
            self.assertEqual(expired.json()["detail"]["code"], "BROKER_SESSION_UNAUTHORIZED")

            forged = await self.client.post(
                "/api/coding/broker/sessions",
                headers=restored_session_headers,
                json={"projectId": str(uuid.uuid4())},
            )
            self.assertEqual(forged.status_code, 403)

            wrong_session = await self.client.post(
                "/api/coding/broker/workflows",
                headers={
                    "Origin": self.origin,
                    "X-Coding-Browser-Session": second_browser_session_id,
                },
                json={
                    "brokerSessionId": broker_session_id,
                    "sessionLeaseToken": lease_token,
                    "userRequest": "Create a synthetic modular project.",
                    "scope": ".",
                    "executionMode": "inline_review",
                },
            )
            self.assertEqual(wrong_session.status_code, 403, wrong_session.text)
            self.assertEqual(
                wrong_session.json()["detail"]["code"],
                "BROKER_BROWSER_SESSION_MISMATCH",
            )

            workflow = await self.client.post(
                "/api/coding/broker/workflows",
                headers=restored_session_headers,
                json={
                    "brokerSessionId": broker_session_id,
                    "sessionLeaseToken": lease_token,
                    "userRequest": "Create a synthetic modular project.",
                    "scope": ".",
                    "executionMode": "inline_review",
                },
            )
            self.assertEqual(workflow.status_code, 200, workflow.text)
            self.assertEqual(workflow.json()["outcome"], "SUCCESS")
            self.assertTrue(any(item[0] == "/v1/synchronize" for item in forwarded))
            session_forward = next(item for item in forwarded if item[0] == "/v1/sessions")
            workflow_forward = next(item for item in forwarded if item[0] == "/v1/workflows")
            heartbeat_forward = next(item for item in forwarded if item[0] == "/v1/sessions/heartbeat")
            self.assertEqual(session_forward[1], {"projectId": project_id})
            self.assertEqual(
                heartbeat_forward[1],
                {"brokerSessionId": broker_session_id, "sessionLeaseToken": lease_token},
            )
            self.assertEqual(heartbeat_forward[2], self.origin)
            self.assertEqual(workflow_forward[1]["executionMode"], "inline_review")
            self.assertEqual(workflow_forward[2], self.origin)

            release = await self.client.post(
                "/api/coding/broker/sessions/release",
                headers=restored_session_headers,
                json={"brokerSessionId": broker_session_id, "sessionLeaseToken": lease_token},
            )
            self.assertEqual(release.status_code, 200)
            self.assertNotIn(str(self.project_root), release.text)
        finally:
            upstream.shutdown()
            upstream.server_close()
            thread.join(timeout=2)

    async def test_browser_recognizes_desktop_authorized_project_and_attaches_cleanly(self):
        project_id = str(uuid.uuid4())
        normalized_root = str(self.project_root).replace("\\", "/")
        if sys.platform == "win32":
            normalized_root = normalized_root.lower()
        root_hash = hashlib.sha256(normalized_root.encode("utf-8")).hexdigest()
        synchronization_server, synchronization_thread = start_synchronization_server()
        try:
            endpoint = f"http://127.0.0.1:{synchronization_server.server_address[1]}"
            set_state_resp = await self.client.post(
                "/api/coding/project-state",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={"projectRoot": str(self.project_root)},
            )
            self.assertEqual(set_state_resp.status_code, 200)
            self.assertEqual(set_state_resp.json()["status"], "PROJECT_ATTACHED")

            reg_resp = await self.client.post(
                "/api/coding/broker/register",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={
                    "endpoint": endpoint,
                    "projects": [{"projectId": project_id, "rootHash": root_hash}],
                },
            )
            self.assertEqual(reg_resp.status_code, 200)

            browser_headers = {
                "Origin": self.origin,
                "X-Coding-Browser-Session": self.browser_session_id,
            }
            state_resp = await self.client.get("/api/coding/project-state", headers=browser_headers)
            self.assertEqual(state_resp.status_code, 200)
            state_data = state_resp.json()
            self.assertEqual(state_data["status"], "PROJECT_NOT_ATTACHED")
            self.assertFalse(state_data["attached"])
            self.assertIsNone(state_data["projectRoot"])
            self.assertEqual(state_data["registeredProjectRoot"], str(self.project_root))

            fake_dir = tempfile.TemporaryDirectory(prefix="forged-project-")
            try:
                forged_attach = await self.client.post(
                    "/api/coding/project-attach",
                    headers=browser_headers,
                    json={"projectRoot": fake_dir.name},
                )
                self.assertEqual(forged_attach.status_code, 403)
                self.assertEqual(forged_attach.json()["detail"]["code"], "BROKER_PROJECT_UNAUTHORIZED")
            finally:
                fake_dir.cleanup()

            attach_resp = await self.client.post(
                "/api/coding/project-attach",
                headers=browser_headers,
                json={"projectRoot": state_data["registeredProjectRoot"]},
            )
            self.assertEqual(attach_resp.status_code, 200)
            attached_data = attach_resp.json()
            self.assertEqual(attached_data["status"], "PROJECT_ATTACHED")
            self.assertTrue(attached_data["attached"])
            self.assertEqual(attached_data["projectRoot"], str(self.project_root))

            recheck_resp = await self.client.get("/api/coding/project-state", headers=browser_headers)
            self.assertEqual(recheck_resp.status_code, 200)
            recheck_data = recheck_resp.json()
            self.assertEqual(recheck_data["status"], "PROJECT_ATTACHED")
            self.assertTrue(recheck_data["attached"])
            self.assertEqual(recheck_data["projectRoot"], str(self.project_root))

            clear_resp = await self.client.post("/api/coding/project-clear", headers=browser_headers)
            self.assertEqual(clear_resp.status_code, 200)
            post_clear_resp = await self.client.get("/api/coding/project-state", headers=browser_headers)
            self.assertEqual(post_clear_resp.status_code, 200, post_clear_resp.text)
            self.assertEqual(post_clear_resp.json()["status"], "PROJECT_NOT_ATTACHED")
        finally:
            synchronization_server.shutdown()
            synchronization_server.server_close()
            synchronization_thread.join(timeout=2)

    async def test_publication_ordering_and_epoch_validation(self):
        # 1. A snapshot is captured; B publishes successfully; delayed A arrives afterward. Backend remains at B.
        epoch_resp = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
        )
        self.assertEqual(epoch_resp.status_code, 200)
        epoch = epoch_resp.json()["epoch"]
        self.assertEqual(epoch, 1)

        endpoint = "http://127.0.0.1:19999"
        proj_a = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-a").hexdigest()}
        proj_b = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-b").hexdigest()}

        payload_a = {"endpoint": endpoint, "projects": [proj_a], "epoch": epoch, "sequence": 1}
        payload_b = {"endpoint": endpoint, "projects": [proj_b], "epoch": epoch, "sequence": 2}

        resp_b = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=payload_b,
        )
        self.assertEqual(resp_b.status_code, 200)
        self.assertEqual(resp_b.json()["projectCount"], 1)

        resp_a = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=payload_a,
        )
        self.assertEqual(resp_a.status_code, 409)
        self.assertIn("Stale publication sequence", resp_a.text)

        with index._trusted_desktop_broker_lock:
            current_projects = index._trusted_desktop_broker_state.get("projects")
            self.assertEqual(len(current_projects), 1)
            self.assertEqual(current_projects[0]["projectId"], proj_b["projectId"])

        # 2. A detach publication completes; delayed pre-detach A arrives afterward. Backend remains detached.
        detach_payload = {"endpoint": endpoint, "projects": [], "epoch": epoch, "sequence": 3}
        resp_detach = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=detach_payload,
        )
        self.assertEqual(resp_detach.status_code, 200)
        self.assertEqual(resp_detach.json()["projectCount"], 0)

        resp_delayed = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=payload_a,
        )
        self.assertEqual(resp_delayed.status_code, 409)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(len(index._trusted_desktop_broker_state.get("projects", [])), 0)

        # 8. Duplicate same-sequence/same-payload request is handled idempotently.
        resp_idempotent = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=detach_payload,
        )
        self.assertEqual(resp_idempotent.status_code, 200)
        self.assertTrue(resp_idempotent.json().get("idempotent"))

        # 9. Same sequence with conflicting payload is rejected.
        conflicting_payload = {"endpoint": endpoint, "projects": [proj_a], "epoch": epoch, "sequence": 3}
        resp_conflicting = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json=conflicting_payload,
        )
        self.assertEqual(resp_conflicting.status_code, 409)
        self.assertIn("Conflicting payload", resp_conflicting.text)

        # 10. Invalid authentication and invalid project data remain rejected.
        resp_unauth = await self.client.post(
            "/api/coding/broker/register",
            json={"endpoint": endpoint, "projects": [], "epoch": epoch, "sequence": 4},
        )
        self.assertEqual(resp_unauth.status_code, 401)

        resp_invalid = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [{"projectId": "not-a-uuid", "rootHash": "bad"}], "epoch": epoch, "sequence": 4},
        )
        self.assertEqual(resp_invalid.status_code, 400)

        # 6. Two publisher instances attempt publication; old epoch is rejected.
        # 7. Old publisher resumes after a newer epoch has been issued.
        epoch2_resp = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
        )
        self.assertEqual(epoch2_resp.status_code, 200)
        epoch2 = epoch2_resp.json()["epoch"]
        self.assertEqual(epoch2, 2)

        resp_old_epoch = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_a], "epoch": epoch, "sequence": 4},
        )
        self.assertEqual(resp_old_epoch.status_code, 409)
        self.assertIn("Stale publisher epoch", resp_old_epoch.text)

        resp_future_epoch = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_a], "epoch": 999, "sequence": 1},
        )
        self.assertEqual(resp_future_epoch.status_code, 409)
        self.assertIn("Unrecognized publisher epoch", resp_future_epoch.text)

        resp_new_epoch = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_b], "epoch": epoch2, "sequence": 1},
        )
        self.assertEqual(resp_new_epoch.status_code, 200)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state["projects"][0]["projectId"], proj_b["projectId"])

        # 11. Broker Host and Electron Main cannot bypass publication ordering without epoch.
        resp_no_epoch = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_a]},
        )
        self.assertEqual(resp_no_epoch.status_code, 400)

        # 12. Backend restart/reconnect behavior against epoch lifecycle.
        with index._trusted_desktop_broker_lock:
            index._trusted_desktop_broker_state.clear()
            index._trusted_desktop_broker_state.update({"endpoint": None, "projects": [], "sessions": {}})

        resp_after_restart = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_b], "epoch": epoch2, "sequence": 2},
        )
        self.assertEqual(resp_after_restart.status_code, 409)
        self.assertIn("No active publisher epoch", resp_after_restart.text)

        new_epoch_resp = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
        )
        self.assertEqual(new_epoch_resp.status_code, 200)
        restarted_epoch = new_epoch_resp.json()["epoch"]
        self.assertEqual(restarted_epoch, 1)

        resp_reconnect = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_b], "epoch": restarted_epoch, "sequence": 1},
        )
        self.assertEqual(resp_reconnect.status_code, 200)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state["projects"][0]["projectId"], proj_b["projectId"])

    async def test_concurrent_publication_and_retry_ordering(self):
        # 3. Network request fails; retry uses latest snapshot, not stale captured data.
        # 4 & 5. Background retry overlaps direct registration / startup sync
        epoch_resp = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
        )
        epoch = epoch_resp.json()["epoch"]
        endpoint = "http://127.0.0.1:19999"
        proj_a = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-a").hexdigest()}
        proj_b = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-b").hexdigest()}

        barrier_a = asyncio.Event()

        async def task_a():
            await barrier_a.wait()
            return await self.client.post(
                "/api/coding/broker/register",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={"endpoint": endpoint, "projects": [proj_a], "epoch": epoch, "sequence": 1},
            )

        async def task_b():
            return await self.client.post(
                "/api/coding/broker/register",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={"endpoint": endpoint, "projects": [proj_b], "epoch": epoch, "sequence": 2},
            )

        fut_a = asyncio.create_task(task_a())
        fut_b = asyncio.create_task(task_b())

        res_b = await fut_b
        self.assertEqual(res_b.status_code, 200)

        barrier_a.set()
        res_a = await fut_a
        self.assertEqual(res_a.status_code, 409)

        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state["projects"][0]["projectId"], proj_b["projectId"])

    async def test_publisher_ownership_lease_arbitration_and_failover(self):
        main_pub_id = f"main-{uuid.uuid4()}"
        host_pub_id = f"host-{uuid.uuid4()}"
        endpoint = "http://127.0.0.1:19999"
        proj_a = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-a").hexdigest()}
        proj_b = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-b").hexdigest()}

        # 1. Main acquires epoch -> becomes ACTIVE
        res_main = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": main_pub_id, "mode": "acquire", "leaseDurationSeconds": 1.0},
        )
        self.assertEqual(res_main.status_code, 200)
        data_main = res_main.json()
        self.assertEqual(data_main["status"], "ACTIVE")
        self.assertEqual(data_main["activePublisherId"], main_pub_id)
        main_epoch = data_main["epoch"]

        # 2. Duplicate same-publisher epoch request -> idempotent lease extension without epoch bump
        res_main_dup = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": main_pub_id, "mode": "acquire"},
        )
        self.assertEqual(res_main_dup.status_code, 200)
        data_dup = res_main_dup.json()
        self.assertEqual(data_dup["status"], "ACTIVE")
        self.assertEqual(data_dup["epoch"], main_epoch)

        # 3. Host attempts to acquire -> gets 409 STANDBY while Main holds active lease
        res_host = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": host_pub_id, "mode": "acquire"},
        )
        self.assertEqual(res_host.status_code, 409)
        data_host = res_host.json()
        self.assertEqual(data_host["status"], "STANDBY")
        self.assertEqual(data_host["activePublisherId"], main_pub_id)

        # 4. Host attempts publication -> rejected as not the active publisher
        res_host_pub = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_b], "epoch": main_epoch, "sequence": 1, "publisherId": host_pub_id},
        )
        self.assertEqual(res_host_pub.status_code, 409)
        self.assertIn("not the active publisher", res_host_pub.text)

        # 5. Main publishes successfully -> accepted and extends lease
        res_main_pub = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj_a], "epoch": main_epoch, "sequence": 1, "publisherId": main_pub_id},
        )
        self.assertEqual(res_main_pub.status_code, 200)
        self.assertEqual(res_main_pub.json()["registered"], True)

        # 6. Clean shutdown: Main releases epoch
        res_release = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": main_pub_id, "mode": "release", "epoch": main_epoch},
        )
        self.assertEqual(res_release.status_code, 200)
        self.assertEqual(res_release.json()["status"], "RELEASED")

        # 7. Host now acquires immediately -> becomes ACTIVE with epoch + 1
        res_host_takeover = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": host_pub_id, "mode": "acquire", "leaseDurationSeconds": 0.5},
        )
        self.assertEqual(res_host_takeover.status_code, 200)
        data_takeover = res_host_takeover.json()
        self.assertEqual(data_takeover["status"], "ACTIVE")
        self.assertEqual(data_takeover["activePublisherId"], host_pub_id)
        host_epoch = data_takeover["epoch"]
        self.assertEqual(host_epoch, main_epoch + 1)

        # 8. Host crashes without release: lease expiration after timeout
        await asyncio.sleep(0.6)
        res_main_recovery = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": main_pub_id, "mode": "acquire"},
        )
        self.assertEqual(res_main_recovery.status_code, 200)
        data_recovery = res_main_recovery.json()
        self.assertEqual(data_recovery["status"], "ACTIVE")
        self.assertEqual(data_recovery["activePublisherId"], main_pub_id)
        self.assertEqual(data_recovery["epoch"], host_epoch + 1)

    async def test_simultaneous_epoch_acquisition_arbitration(self):
        main_pub_id = f"main-concurrent-{uuid.uuid4()}"
        host_pub_id = f"host-concurrent-{uuid.uuid4()}"

        barrier = asyncio.Event()

        async def acquire_task(pub_id):
            await barrier.wait()
            return await self.client.post(
                "/api/coding/broker/epoch",
                headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
                json={"publisherId": pub_id, "mode": "acquire"},
            )

        fut_a = asyncio.create_task(acquire_task(main_pub_id))
        fut_b = asyncio.create_task(acquire_task(host_pub_id))

        barrier.set()
        res_a, res_b = await asyncio.gather(fut_a, fut_b)

        statuses = {res_a.status_code, res_b.status_code}
        self.assertEqual(statuses, {200, 409})

        active_res = res_a if res_a.status_code == 200 else res_b
        standby_res = res_b if res_a.status_code == 200 else res_a

        self.assertEqual(active_res.json()["status"], "ACTIVE")
        self.assertEqual(standby_res.json()["status"], "STANDBY")
        self.assertEqual(standby_res.json()["activePublisherId"], active_res.json()["activePublisherId"])

    async def test_publisher_heartbeat_renewal_and_validation(self):
        pub_id = f"pub-{uuid.uuid4()}"
        standby_id = f"standby-{uuid.uuid4()}"

        # 1. Acquire epoch -> becomes ACTIVE
        res_acq = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "acquire", "leaseDurationSeconds": 1.0},
        )
        self.assertEqual(res_acq.status_code, 200)
        curr_epoch = res_acq.json()["epoch"]

        # 2. Repeated renewal preserves epoch and owner (Heartbeat 1, 2)
        res_renew1 = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "renew", "epoch": curr_epoch, "leaseDurationSeconds": 1.0},
        )
        self.assertEqual(res_renew1.status_code, 200)
        data_renew1 = res_renew1.json()
        self.assertEqual(data_renew1["status"], "ACTIVE")
        self.assertEqual(data_renew1["epoch"], curr_epoch)
        self.assertEqual(data_renew1["publisherId"], pub_id)

        res_renew2 = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "renew", "epoch": curr_epoch, "leaseDurationSeconds": 1.0},
        )
        self.assertEqual(res_renew2.status_code, 200)
        self.assertEqual(res_renew2.json()["epoch"], curr_epoch)

        # 3. Renewal without publisher ID is rejected (400)
        res_no_pub = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"mode": "renew", "epoch": curr_epoch},
        )
        self.assertEqual(res_no_pub.status_code, 400)

        # 4. Renewal without epoch is rejected (400)
        res_no_epoch = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "renew"},
        )
        self.assertEqual(res_no_epoch.status_code, 400)

        # 5. Renewal with stale epoch is rejected (409 STALE_EPOCH)
        res_stale_epoch = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "renew", "epoch": curr_epoch - 1},
        )
        self.assertEqual(res_stale_epoch.status_code, 409)
        self.assertEqual(res_stale_epoch.json()["status"], "STALE_EPOCH")

        # 6. Standby publisher cannot renew (409 EXPIRED / NOT_ACTIVE)
        res_standby_renew = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": standby_id, "mode": "renew", "epoch": curr_epoch},
        )
        self.assertEqual(res_standby_renew.status_code, 409)
        self.assertEqual(res_standby_renew.json()["status"], "EXPIRED")

        # 7. Renewal after lease expiration is rejected (409 EXPIRED)
        # Re-acquire with short 0.1s TTL
        await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "acquire", "leaseDurationSeconds": 0.1},
        )
        await asyncio.sleep(0.2)
        res_expired_renew = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_id, "mode": "renew", "epoch": curr_epoch},
        )
        self.assertEqual(res_expired_renew.status_code, 409)
        self.assertEqual(res_expired_renew.json()["status"], "EXPIRED")

    async def test_publisher_ownership_security_and_strict_modes(self):
        pub_a = f"owner-a-{uuid.uuid4()}"
        pub_b = f"owner-b-{uuid.uuid4()}"
        endpoint = "http://127.0.0.1:19999"
        proj = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-sec").hexdigest()}

        # 1. Unknown mode returns HTTP 400 and does not increment epoch
        res_bad_mode = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "invalid_mode_test"},
        )
        self.assertEqual(res_bad_mode.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("publisherEpoch", 0), 0)

        # 2. Acquire valid epoch -> Owner A is ACTIVE
        res_acq_a = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "acquire", "leaseDurationSeconds": 10.0},
        )
        self.assertEqual(res_acq_a.status_code, 200)
        epoch_a = res_acq_a.json()["epoch"]

        # 3. Release without publisher ID is rejected (400)
        res_rel_no_id = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"mode": "release", "epoch": epoch_a},
        )
        self.assertEqual(res_rel_no_id.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 4. Release with null publisher ID is rejected (400)
        res_rel_null = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": None, "mode": "release", "epoch": epoch_a},
        )
        self.assertEqual(res_rel_null.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 4a. Release without epoch is rejected (400)
        res_rel_no_epoch = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release"},
        )
        self.assertEqual(res_rel_no_epoch.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)
            self.assertEqual(index._trusted_desktop_broker_state.get("currentEpoch"), epoch_a)

        # 4b. Release with null epoch is rejected (400)
        res_rel_null_epoch = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": None},
        )
        self.assertEqual(res_rel_null_epoch.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)
            self.assertEqual(index._trusted_desktop_broker_state.get("currentEpoch"), epoch_a)

        # 4c. Release with boolean True epoch is rejected (400)
        res_rel_bool_true = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": True},
        )
        self.assertEqual(res_rel_bool_true.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 4d. Release with boolean False epoch is rejected (400)
        res_rel_bool_false = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": False},
        )
        self.assertEqual(res_rel_bool_false.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 4e. Release with string epoch is rejected (400)
        res_rel_str = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": str(epoch_a)},
        )
        self.assertEqual(res_rel_str.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 4f. Release with float epoch is rejected (400)
        res_rel_float = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": float(epoch_a)},
        )
        self.assertEqual(res_rel_float.status_code, 400)
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 5. Release with mismatched publisher ID is rejected (403 IGNORED)
        res_rel_fake = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_b, "mode": "release", "epoch": epoch_a},
        )
        self.assertEqual(res_rel_fake.status_code, 403)
        self.assertEqual(res_rel_fake.json()["status"], "IGNORED")
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 6. Release with stale epoch is rejected (409 STALE_EPOCH)
        res_rel_stale = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": epoch_a - 1},
        )
        self.assertEqual(res_rel_stale.status_code, 409)
        self.assertEqual(res_rel_stale.json()["status"], "STALE_EPOCH")
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_a)

        # 7. Anonymous registration cannot bypass epoch-managed ownership
        res_anon_reg = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj], "epoch": epoch_a, "sequence": 1},
        )
        self.assertEqual(res_anon_reg.status_code, 409)
        self.assertIn("Publisher ID is required", res_anon_reg.text)

        # 8. Mismatched publisher registration is rejected
        res_fake_reg = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"endpoint": endpoint, "projects": [proj], "epoch": epoch_a, "sequence": 1, "publisherId": pub_b},
        )
        self.assertEqual(res_fake_reg.status_code, 409)
        self.assertIn("not the active publisher", res_fake_reg.text)

        # 9. Valid release by owner A with exact epoch succeeds
        res_rel_valid = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": epoch_a},
        )
        self.assertEqual(res_rel_valid.status_code, 200)
        self.assertEqual(res_rel_valid.json()["status"], "RELEASED")
        with index._trusted_desktop_broker_lock:
            self.assertIsNone(index._trusted_desktop_broker_state.get("activePublisherId"))

        # 10. Owner B acquires new epoch
        res_acq_b = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_b, "mode": "acquire", "leaseDurationSeconds": 10.0},
        )
        self.assertEqual(res_acq_b.status_code, 200)
        epoch_b = res_acq_b.json()["epoch"]
        self.assertEqual(epoch_b, epoch_a + 1)

        # 11. Stale owner A cannot release new owner B's lease
        res_stale_release = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_a, "mode": "release", "epoch": epoch_a},
        )
        self.assertEqual(res_stale_release.status_code, 403)
        self.assertEqual(res_stale_release.json()["status"], "IGNORED")
        with index._trusted_desktop_broker_lock:
            self.assertEqual(index._trusted_desktop_broker_state.get("activePublisherId"), pub_b)

    async def test_trusted_app_token_resolves_project_without_browser_session_409(self):
        # Trusted desktop renderer (Origin in TRUSTED_RENDERER_ORIGINS + valid X-Coding-Auth)
        # must not hit 409 BROKER_PROJECT_UNAUTHORIZED when browserSessions is empty.
        workflows_resp = await self.client.get(
            "/api/coding/workflows",
            params={"projectRoot": str(self.project_root)},
            headers={
                "Origin": self.origin,
                "X-Coding-Auth": index.CODING_AUTH_TOKEN,
                "X-Coding-Browser-Session": self.browser_session_id,
            },
        )
        self.assertEqual(workflows_resp.status_code, 200, workflows_resp.text)

        budget_resp = await self.client.post(
            "/api/coding/context-budget",
            headers={
                "Origin": self.origin,
                "X-Coding-Auth": index.CODING_AUTH_TOKEN,
                "X-Coding-Browser-Session": self.browser_session_id,
            },
            json={"projectRoot": str(self.project_root), "messages": [], "activeFiles": [], "prompt": ""},
        )
        self.assertEqual(budget_resp.status_code, 200, budget_resp.text)

        # Unauthenticated browser session without attachment still fails closed for explicit projectRoot
        unbound_browser_resp = await self.client.get(
            "/api/coding/workflows",
            params={"projectRoot": str(self.project_root)},
            headers={
                "Origin": self.origin,
                "X-Coding-Browser-Session": self.browser_session_id,
            },
        )
        self.assertEqual(unbound_browser_resp.status_code, 409, unbound_browser_resp.text)

        # Omitting projectRoot on unbound browser session succeeds gracefully without 409
        empty_browser_resp = await self.client.get(
            "/api/coding/workflows",
            headers={
                "Origin": self.origin,
                "X-Coding-Browser-Session": self.browser_session_id,
            },
        )
        self.assertEqual(empty_browser_resp.status_code, 200, empty_browser_resp.text)

    async def test_broker_epoch_reclaims_dead_pid_and_same_session_retry(self):
        # 1. Live publisher with distinct session still blocks concurrent publisher with 409 STANDBY
        pub_live = f"pub-live-{uuid.uuid4()}"
        pub_rival = f"pub-rival-{uuid.uuid4()}"
        live_pid = os.getpid()
        res_live = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_live,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": live_pid,
                "publisherSession": "session-alpha",
            },
        )
        self.assertEqual(res_live.status_code, 200, res_live.text)
        epoch_live = res_live.json()["epoch"]

        res_rival = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_rival,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": live_pid + 1,
                "publisherSession": "session-beta",
            },
        )
        self.assertEqual(res_rival.status_code, 409, res_rival.text)
        self.assertEqual(res_rival.json()["status"], "STANDBY")

        # 2. Same-session retry from a different PID reclaims cleanly with 200 ACTIVE
        pub_retry = f"pub-retry-{uuid.uuid4()}"
        res_retry = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_retry,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": live_pid + 2,
                "publisherSession": "session-alpha",
            },
        )
        self.assertEqual(res_retry.status_code, 200, res_retry.text)
        self.assertEqual(res_retry.json()["status"], "ACTIVE")
        self.assertEqual(res_retry.json()["activePublisherId"], pub_retry)
        self.assertGreater(res_retry.json()["epoch"], epoch_live)

        # 3. Dead previous publisher PID allows new publisher (even without matching session) to reclaim 200 ACTIVE
        dead_proc = subprocess.Popen([sys.executable, "-c", "pass"])
        dead_proc.wait(timeout=10)
        res_rel = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_retry, "mode": "release", "epoch": res_retry.json()["epoch"]},
        )
        self.assertEqual(res_rel.status_code, 200, res_rel.text)

        pub_dead = f"pub-dead-{uuid.uuid4()}"
        res_dead_owner = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_dead,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": dead_proc.pid,
                "publisherSession": "session-dead",
            },
        )
        self.assertEqual(res_dead_owner.status_code, 200, res_dead_owner.text)

        pub_reclaimer = f"pub-reclaimer-{uuid.uuid4()}"
        res_reclaim = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_reclaimer,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": live_pid,
            },
        )
        self.assertEqual(res_reclaim.status_code, 200, res_reclaim.text)
        self.assertEqual(res_reclaim.json()["status"], "ACTIVE")
        self.assertEqual(res_reclaim.json()["activePublisherId"], pub_reclaimer)

    async def test_broker_register_reclaims_dead_pid_and_same_session_retry(self):
        endpoint = f"http://127.0.0.1:{reserve_port()}"
        proj = {"projectId": str(uuid.uuid4()), "rootHash": hashlib.sha256(b"proj-reclaim-reg").hexdigest()}
        live_pid = os.getpid()
        pub_live = f"reg-live-{uuid.uuid4()}"
        pub_rival = f"reg-rival-{uuid.uuid4()}"

        res_live = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_live,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": live_pid,
                "publisherSession": "reg-session-alpha",
            },
        )
        self.assertEqual(res_live.status_code, 200, res_live.text)
        epoch_live = res_live.json()["epoch"]

        # Distinct session from live publisher still blocked with 409
        res_rival_reg = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "endpoint": endpoint,
                "projects": [proj],
                "epoch": epoch_live,
                "sequence": 1,
                "publisherId": pub_rival,
                "publisherPid": live_pid + 1,
                "publisherSession": "reg-session-beta",
            },
        )
        self.assertEqual(res_rival_reg.status_code, 409, res_rival_reg.text)

        # Same-session retry reclaims cleanly via /api/coding/broker/register with 200
        pub_retry = f"reg-retry-{uuid.uuid4()}"
        res_retry_reg = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "endpoint": endpoint,
                "projects": [proj],
                "epoch": epoch_live,
                "sequence": 1,
                "publisherId": pub_retry,
                "publisherPid": live_pid + 2,
                "publisherSession": "reg-session-alpha",
            },
        )
        self.assertEqual(res_retry_reg.status_code, 200, res_retry_reg.text)
        self.assertTrue(res_retry_reg.json().get("reclaimed"))
        self.assertGreater(res_retry_reg.json()["epoch"], epoch_live)

        # Dead previous PID also allows /api/coding/broker/register reclaim
        dead_proc = subprocess.Popen([sys.executable, "-c", "pass"])
        dead_proc.wait(timeout=10)
        res_rel = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={"publisherId": pub_retry, "mode": "release", "epoch": res_retry_reg.json()["epoch"]},
        )
        self.assertEqual(res_rel.status_code, 200, res_rel.text)

        pub_dead = f"reg-dead-{uuid.uuid4()}"
        res_dead = await self.client.post(
            "/api/coding/broker/epoch",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "publisherId": pub_dead,
                "mode": "acquire",
                "leaseDurationSeconds": 10.0,
                "publisherPid": dead_proc.pid,
                "publisherSession": "reg-session-dead",
            },
        )
        self.assertEqual(res_dead.status_code, 200, res_dead.text)
        epoch_dead = res_dead.json()["epoch"]

        pub_reclaimer = f"reg-reclaimer-{uuid.uuid4()}"
        res_reclaim_reg = await self.client.post(
            "/api/coding/broker/register",
            headers={"X-Coding-Auth": index.CODING_AUTH_TOKEN},
            json={
                "endpoint": endpoint,
                "projects": [proj],
                "epoch": epoch_dead,
                "sequence": 1,
                "publisherId": pub_reclaimer,
                "publisherPid": live_pid,
            },
        )
        self.assertEqual(res_reclaim_reg.status_code, 200, res_reclaim_reg.text)
        self.assertTrue(res_reclaim_reg.json().get("reclaimed"))
        self.assertGreater(res_reclaim_reg.json()["epoch"], epoch_dead)


if __name__ == "__main__":
    unittest.main()
