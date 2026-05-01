// AE-AI-Agent — App orchestrator
// Lives inside ui_kits/plugin/index.html. Drives a fake conversation
// across all 4 tool-card states with realistic morphing.

function App() {
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [provider, setProvider] = React.useState('anthropic');
  const [model, setModel] = React.useState('Sonnet 4.6');
  const [thinking, setThinking] = React.useState('Medium');
  const [composer, setComposer] = React.useState('');
  const [status, setStatus] = React.useState('idle');

  // Demo conversation state
  const [messages, setMessages] = React.useState([
    { type: 'user', text: 'Создай красный солид «TEST» в активной композиции' },
    { type: 'asst', text: 'Создаю красный солид размером 1920×1080 в активной композиции.' },
    { type: 'tool', id: 't1',
      title: 'Создаю слой в композиции',
      state: 'executing',
      result: '✓ Создан слой «TEST» (#0)\n  comp: Main_1080p\n  size: 1920 × 1080\n  color: rgb(232, 60, 60)',
      expanded: false,
    },
  ]);
  const [turnDone, setTurnDone] = React.useState(false);

  function setTool(id, patch) {
    setMessages(ms => ms.map(m => m.id === id ? { ...m, ...patch } : m));
  }

  React.useEffect(() => {
    setStatus('streaming');
    const t = setTimeout(() => {
      setTool('t1', { state: 'done', expanded: true });
      setStatus('idle');
      setMessages(ms => [...ms, { type: 'asst', text: 'Готово. Слой «TEST» создан в композиции «Main_1080p».' }]);
      setTurnDone(true);
    }, 1200);
    return () => clearTimeout(t);
  }, []);

  function expandTool(id) {
    setMessages(ms => ms.map(m => m.id === id ? { ...m, expanded: !m.expanded } : m));
  }

  function send(text) {
    setMessages(ms => [...ms, { type: 'user', text }]);
    setComposer('');
    setStatus('thinking');
    setTimeout(() => {
      setStatus('streaming');
      setMessages(ms => [...ms, { type: 'asst', text: 'Сейчас посмотрю композицию…' }]);
      setTimeout(() => setStatus('idle'), 1000);
    }, 600);
  }

  function pickExample(s) { setComposer(s); }

  // Sidebar toggle: at small widths, it becomes drawer; otherwise it pushes
  function toggleSidebar() {
    if (window.innerWidth < 600) setDrawerOpen(d => !d);
    else setSidebarOpen(s => !s);
  }

  const isEmpty = messages.length === 0;

  return (
    <div className="app">
      <TopBar onToggleSidebar={toggleSidebar}
              onCollapse={() => setSidebarOpen(false)}
              sidebarOpen={sidebarOpen} />
      <div className={`body ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
        <Sidebar provider={provider} onProviderChange={setProvider}
                 onNewChat={() => setMessages([])}
                 onClearChat={() => setMessages([])}
                 onLogout={() => {}} />
        <section className="chat">
          <div className="messages">
            {isEmpty ? (
              <EmptyState onPick={pickExample} />
            ) : (
              messages.map((m, i) => {
                if (m.type === 'user') return <UserBubble key={i}>{m.text}</UserBubble>;
                if (m.type === 'asst') return <AssistantBubble key={i}>{m.text}</AssistantBubble>;
                if (m.type === 'tool') return (
                  <ToolCard key={m.id}
                    title={m.title} state={m.state}
                    description={m.description} result={m.result}
                    expanded={m.expanded} error={m.error}
                    onExpand={() => expandTool(m.id)} />
                );
                return null;
              })
            )}
          </div>
          <Composer value={composer} onChange={setComposer} onSubmit={send}
                    status={status}
                    model={model} thinking={thinking}
                    onModel={setModel} onThinking={setThinking} />
        </section>
      </div>

      {drawerOpen && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <div className="drawer-sidebar">
            <Sidebar provider={provider} onProviderChange={setProvider}
                     onNewChat={() => { setMessages([]); setDrawerOpen(false); }}
                     onClearChat={() => { setMessages([]); setDrawerOpen(false); }}
                     onLogout={() => {}} />
          </div>
        </>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
