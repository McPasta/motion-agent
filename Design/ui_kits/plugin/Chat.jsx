// AE-AI-Agent — Chat bubbles + empty state

function UserBubble({ children }) {
  return <div className="msg-row user"><div className="bubble user">{children}</div></div>;
}

function AssistantBubble({ children }) {
  return (
    <div className="msg-row asst">
      <div className="asst-ic"><IconSparkles size={13} /></div>
      <div className="bubble asst">{children}</div>
    </div>
  );
}

function ExampleChips({ items, onPick }) {
  return (
    <div className="chips">
      {items.map((s, i) => (
        <button key={i} className="chip" onClick={() => onPick(s)}>{s}</button>
      ))}
    </div>
  );
}

function EmptyState({ onPick }) {
  return (
    <div className="empty">
      <div className="empty-ic"><IconMessage size={40} stroke={1.4} /></div>
      <h2 className="empty-h">Добро пожаловать</h2>
      <p className="empty-sub">Спросите что-нибудь о вашем проекте</p>
      <ExampleChips
        items={[
          'Создай красный солид «TEST»',
          'Анимируй позицию по эстафете',
          'Объясни выражение wiggle',
        ]}
        onPick={onPick}
      />
    </div>
  );
}

Object.assign(window, { UserBubble, AssistantBubble, EmptyState, ExampleChips });
