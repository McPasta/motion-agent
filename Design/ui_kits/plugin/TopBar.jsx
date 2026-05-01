// AE-AI-Agent — Top bar
// Sticky 40px bar with logo + hamburger + collapse arrow.

function TopBar({ onToggleSidebar, onCollapse, sidebarOpen, accentVar }) {
  return (
    <header className="topbar">
      <button className="icon-btn" onClick={onToggleSidebar} aria-label="Toggle sidebar">
        <IconMenu size={18} />
      </button>
      <div className="logo-lock">
        <svg width="20" height="20" viewBox="0 0 32 32">
          <rect x="2" y="2" width="28" height="28" rx="7" fill={accentVar || "var(--accent)"} />
          <path d="M10 23 L16 9 L22 23 M12.5 18 H19.5"
                stroke="#1e1e1e" strokeWidth="2.4"
                strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
        <span className="logo-wm">AE-AI-Agent</span>
      </div>
      <span className="ver tabular">v1.0</span>
      <div style={{flex: 1}} />
    </header>
  );
}

window.TopBar = TopBar;
