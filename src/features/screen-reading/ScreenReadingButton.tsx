interface ScreenReadingButtonProps {
  chatStreaming: boolean;
  onReadScreen: () => void;
  screenReading: boolean;
  enabled: boolean;
}

export function ScreenReadingButton({
  chatStreaming,
  onReadScreen,
  screenReading,
  enabled,
}: ScreenReadingButtonProps) {
  return (
    <button
      type="button"
      onClick={onReadScreen}
      disabled={!enabled || screenReading || chatStreaming}
      aria-label="Read shared screen"
      className="ui-button shrink-0 border border-cyan-500/40 px-3 text-xs text-cyan-300 hover:bg-cyan-500/10 disabled:opacity-40"
    >
      {screenReading ? 'Reading screen...' : 'Read screen'}
    </button>
  );
}
