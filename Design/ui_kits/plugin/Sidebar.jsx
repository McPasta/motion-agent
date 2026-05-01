// AE-AI-Agent — Sidebar
// API provider tabs, account info, action rows, saved scripts placeholder.

function ProviderTabs({ active, onChange }) {
  const items = [
    { id: 'anthropic', label: 'Anthropic', enabled: true },
    { id: 'gemini', label: 'Gemini', enabled: false },
    { id: 'openai', label: 'OpenAI', enabled: false },
    { id: 'local', label: 'Local', enabled: false },
  ];
  return (
    <div className="tabs-wrap">
      <div className="tabs" role="tablist">
        {items.map(t => (
          <button key={t.id}
                  className={`tab ${active === t.id ? 'active' : ''} ${!t.enabled ? 'disabled' : ''}`}
                  role="tab"
                  aria-selected={active === t.id}
                  title={!t.enabled ? 'Появится позже' : null}
                  onClick={() => t.enabled && onChange(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <input type="range" className="tabs-scroller" min="0" max="100" defaultValue="0" aria-label="Прокрутить провайдеров" />
    </div>
  );
}

function AccountCard({ email }) {
  const initial = (email[0] || 'A').toUpperCase();
  return (
    <div className="account-card">
      <div className="avatar">{initial}</div>
      <div className="account-text">
        <div className="account-line">Вошли как</div>
        <div className="account-email">{email}</div>
      </div>
    </div>
  );
}

function SidebarSection({ label, children }) {
  return (
    <section className="sb-section">
      <div className="sb-label">{label}</div>
      <div className="sb-section-body">{children}</div>
    </section>
  );
}

function SidebarRow({ icon, children, danger, onClick }) {
  return (
    <button className={`sb-row ${danger ? 'danger' : ''}`} onClick={onClick}>
      <span className="sb-row-ic">{icon}</span>
      <span>{children}</span>
    </button>
  );
}

function Sidebar({ provider, onProviderChange, onNewChat, onClearChat, onLogout }) {
  return (
    <aside className="sidebar" aria-label="Settings">
      <SidebarSection label="API провайдер">
        <ProviderTabs active={provider} onChange={onProviderChange} />
        <AccountCard email="" />
      </SidebarSection>

      <SidebarSection label="Действия">
        <SidebarRow icon={<IconPlus size={16} />} onClick={onNewChat}>Новый чат</SidebarRow>
        <SidebarRow icon={<IconTrash size={16} />} onClick={onClearChat}>Очистить чат</SidebarRow>
        <SidebarRow icon={<IconLogout size={16} />} onClick={onLogout} danger>Выйти</SidebarRow>
      </SidebarSection>

      <SidebarSection label="Сохранённые скрипты">
        <div className="empty-pill">Появится в v1.x</div>
      </SidebarSection>
    </aside>
  );
}

Object.assign(window, { Sidebar, ProviderTabs, AccountCard, SidebarRow, SidebarSection });
