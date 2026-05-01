// AE-AI-Agent — Tool execution card with 4 states
// State 1: pending  | State 2: executing  | State 3: done  | State 4: error
// Same card morphs between states; never re-mounts.

function ToolCard({ title, state, result, expanded, onExpand, error }) {
  // state: 'pending' | 'executing' | 'done' | 'error'

  const isOpen = (state === 'done' && expanded) || state === 'error';

  let statusIcon = null;
  if (state === 'pending' || state === 'executing') {
    statusIcon = <span className="status spin"><IconLoader size={14} /></span>;
  } else if (state === 'done') {
    statusIcon = <span className="status ok"><IconCheck size={14} /></span>;
  } else if (state === 'error') {
    statusIcon = <span className="status err"><IconX size={14} /></span>;
  }

  return (
    <div className={`tool-card ${state}`}>
      <button className="tool-head" onClick={state === 'done' ? onExpand : null}>
        {state === 'done' && (
          <span className="disc" style={{transform: expanded ? 'rotate(90deg)' : 'rotate(0)'}}>
            <IconChevR size={12} />
          </span>
        )}
        <span className="tool-ic"><IconWrench size={14} /></span>
        <span className="tool-title">{title}</span>
        <span className="tool-status">{statusIcon}</span>
      </button>

      <div className={`tool-body ${isOpen ? 'open' : ''}`}>
        <div className="tool-body-inner">
          {state === 'done' && expanded && result && (
            <pre className="tool-result">{result}</pre>
          )}
          {state === 'error' && (
            <div className="tool-error">{error || 'Не удалось выполнить действие.'}</div>
          )}
        </div>
      </div>
    </div>
  );
}

window.ToolCard = ToolCard;
