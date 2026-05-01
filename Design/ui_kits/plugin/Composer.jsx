// AE-AI-Agent — Composer (Claude Code style)
// Top: textarea (auto-grow up to ~120px). Bottom-left: +, mic.
// Bottom-right: model pill with status dot, opens popover with model + thinking dropdowns.

function ModelPopover({ model, thinking, onModel, onThinking, onClose }) {
  const models = ['Sonnet 4.6', 'Opus 4.6', 'Haiku 4.5'];
  const thinkings = ['Off', 'Low', 'Medium', 'High'];
  return (
    <>
      <div className="pop-shade" onClick={onClose} />
      <div className="popover model-pop">
        <div className="pop-section">
          <div className="pop-label">Модель</div>
          {models.map(m => (
            <button key={m} className={`pop-row ${m === model ? 'active' : ''}`}
                    onClick={() => onModel(m)}>
              <IconSparkles size={13} />
              <span>{m}</span>
              {m === model && <IconCheck size={12} style={{marginLeft:'auto'}} />}
            </button>
          ))}
        </div>
        <div className="pop-divider" />
        <div className="pop-section">
          <div className="pop-label">Уровень рассуждения</div>
          {thinkings.map(t => (
            <button key={t} className={`pop-row ${t === thinking ? 'active' : ''}`}
                    onClick={() => onThinking(t)}>
              <span className="th-dot" data-level={t.toLowerCase()} />
              <span>{t}</span>
              {t === thinking && <IconCheck size={12} style={{marginLeft:'auto'}} />}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

function Composer({ value, onChange, onSubmit, status, model, thinking, onModel, onThinking }) {
  // status: 'idle' | 'thinking' | 'streaming'
  const [popOpen, setPopOpen] = React.useState(false);
  const taRef = React.useRef(null);

  React.useEffect(() => {
    if (taRef.current) {
      taRef.current.style.height = 'auto';
      taRef.current.style.height = Math.min(taRef.current.scrollHeight, 120) + 'px';
    }
  }, [value]);

  function handleKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (value.trim()) onSubmit(value);
    }
  }

  const hasText = !!value.trim();
  return (
    <div className="composer">
      <div className="composer-input-row">
        <div className="composer-ta-wrap">
          {!hasText && (
            <div className="composer-placeholder" aria-hidden="true">
              Опишите задачу или задайте вопрос
            </div>
          )}
          <textarea ref={taRef}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    onKeyDown={handleKey}
                    rows={1} />
        </div>
        <button className={`send-btn-inline ${hasText ? 'active' : ''}`}
                onClick={() => hasText && onSubmit(value)}
                disabled={!hasText}
                title="Отправить"
                aria-label="Отправить">
          <IconSend size={14} />
        </button>
      </div>
      <div className="composer-bar">
        <div className="composer-left">
          <button className="icon-btn sm" title="Прикрепить"><IconPlus size={14} /></button>
        </div>
        <div className="composer-right">
          <button className={`model-pill ${status}`} onClick={() => setPopOpen(!popOpen)}>
            <span className="model-pill-label tabular">{model} · {thinking}</span>
            {status !== 'idle' && (
              <span className={`status-dot ${status}`} aria-hidden="true" />
            )}
          </button>
          {popOpen && (
            <ModelPopover model={model} thinking={thinking}
                          onModel={(m) => { onModel(m); setPopOpen(false); }}
                          onThinking={(t) => { onThinking(t); setPopOpen(false); }}
                          onClose={() => setPopOpen(false)} />
          )}
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { Composer, ModelPopover });
