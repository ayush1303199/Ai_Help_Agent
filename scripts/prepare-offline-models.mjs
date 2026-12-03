import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const sourceDir = path.join(os.homedir(), '.ai-help-agent', 'models');
const targetDir = path.resolve(process.cwd(), 'resources', 'models');

async function main() {
  try {
    const entries = await fs.readdir(sourceDir);
    if (!entries.length) {
      console.log(`No cached ONNX models found in ${sourceDir}; skipping staging.`);
      return;
    }
    await fs.mkdir(targetDir, { recursive: true });
    await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
    console.log(`Staged ${entries.length} cached model entries into ${targetDir}`);
  } catch {
    console.log(`No cached ONNX models found in ${sourceDir}; skipping staging.`);
  }
}

await main();
