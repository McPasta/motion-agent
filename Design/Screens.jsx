// AE-AI-Agent — All 10 key screens as static frames.
// Each frame is a self-contained component that renders a specific plugin state.
// Components reused from ui_kits/plugin/.

// ── Frame: a 420×640 panel with the given children rendered inside it ──
function PanelFrame({ children, accent }) {
  const style = accent ? { '--accent': accent, '--accent-hover': accent, '--accent-soft': accent + '26' } : {};
  return <div className="screen-frame" style={style}>{children}</div>;
}

// ── 01 · Bootstrap ──
function Screen01() {
  return (
    <PanelFrame>
      <div className="app">
        <div className="topbar">
          <div className="logo-lock">
            <svg width="20" height="20" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="7" fill="var(--accent)"/><path d="M10 23 L16 9 L22 23 M12.5 18 H19.5" stroke="#1e1e1e" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none"/></svg>
            <span className="logo-wm">AE-AI-Agent</span>
          </div>
        </div>
        <div className="bootstrap">
          <svg className="boot-mark" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="7" fill="var(--accent)"/><path d="M10 23 L16 9 L22 23 M12.5 18 H19.5" stroke="#1e1e1e" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none"/></svg>
          <div className="boot-h">Подготовка движка Claude…</div>
          <div className="boot-sub">Загружаем модель и зависимости. Это нужно сделать только один раз.</div>
          <div className="progress"><div className="progress-bar" /></div>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 02 · Logged-out ──
function Screen02() {
  return (
    <PanelFrame>
      <div className="app">
        <div className="topbar">
          <div className="logo-lock">
            <svg width="20" height="20" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="7" fill="var(--accent)"/><path d="M10 23 L16 9 L22 23 M12.5 18 H19.5" stroke="#1e1e1e" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none"/></svg>
            <span className="logo-wm">AE-AI-Agent</span>
          </div>
        </div>
        <div className="login">
          <svg className="login-mark" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="7" fill="var(--accent)"/><path d="M10 23 L16 9 L22 23 M12.5 18 H19.5" stroke="#1e1e1e" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none"/></svg>
          <div className="login-h">Войдите, чтобы начать</div>
          <div className="login-sub">Авторизация через Anthropic. Ключ API не требуется — мы используем ваш аккаунт Claude.</div>
          <button className="btn primary lg">Войти через Claude</button>
          <div style={{height: 14}} />
          <div className="p-muted" style={{fontSize: 11}}>Откроется в браузере</div>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 03 · Empty chat (logged in) ──
function Screen03() {
  return (
    <PanelFrame>
      <div className="app">
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={true} onCollapse={()=>{}} />
        <div className="body">
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
          <section className="chat">
            <div className="messages">
              <EmptyState onPick={()=>{}} />
            </div>
            <Composer value="" onChange={()=>{}} onSubmit={()=>{}}
                      status="idle" model="Sonnet 4.6" thinking="Medium"
                      onModel={()=>{}} onThinking={()=>{}} />
          </section>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 04 · Chat with conversation, completed tool card collapsed ──
function Screen04() {
  return (
    <PanelFrame>
      <div className="app">
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={true} onCollapse={()=>{}} />
        <div className="body">
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
          <section className="chat">
            <div className="messages">
              <UserBubble>Создай красный солид «TEST»</UserBubble>
              <AssistantBubble>Создаю красный солид 1920×1080 в активной композиции.</AssistantBubble>
              <ToolCard title="Создаю слой в композиции" state="done" expanded={false}
                        result="" onExpand={()=>{}} />
              <AssistantBubble>Готово. Слой «TEST» создан в «Main_1080p». Что дальше?</AssistantBubble>
              <UserBubble>Анимируй позицию по эстафете между всеми слоями</UserBubble>
              <AssistantBubble>Хорошо. Применю последовательную анимацию позиции по всем слоям композиции с задержкой 0.1с.</AssistantBubble>
            </div>
            <Composer value="" onChange={()=>{}} onSubmit={()=>{}}
                      status="idle" model="Sonnet 4.6" thinking="Medium"
                      onModel={()=>{}} onThinking={()=>{}} />
          </section>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 06 · Tool card expanded vs collapsed ──
function Screen06() {
  return (
    <PanelFrame>
      <div className="app">
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={true} onCollapse={()=>{}} />
        <div className="body">
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
          <section className="chat">
            <div className="messages">
              <div className="p-muted" style={{padding: '4px 0'}}>Свёрнутая (после завершения хода):</div>
              <ToolCard title="Создаю слой в композиции" state="done" expanded={false}
                        onExpand={()=>{}} />
              <div className="p-muted" style={{padding: '12px 0 4px'}}>Развёрнутая (клик по «▸»):</div>
              <ToolCard title="Создаю слой в композиции" state="done" expanded={true}
                        result={'✓ Слой «TEST» создан\n  comp:  Main_1080p\n  index: 1\n  size:  1920 × 1080\n  color: rgb(232, 60, 60)\n  duration: 5.00 s'}
                        onExpand={()=>{}} />
              <div className="p-muted" style={{padding: '12px 0 4px'}}>Состояние ошибки:</div>
              <ToolCard title="Чтение композиции" state="error"
                        error="Активная композиция не выбрана. Откройте композицию и попробуйте снова."
                        onExpand={()=>{}} />
            </div>
            <Composer value="" onChange={()=>{}} onSubmit={()=>{}}
                      status="idle" model="Sonnet 4.6" thinking="Medium"
                      onModel={()=>{}} onThinking={()=>{}} />
          </section>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 07 · Composer popover open ──
function Screen07() {
  return (
    <PanelFrame>
      <div className="app">
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={true} onCollapse={()=>{}} />
        <div className="body">
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
          <section className="chat">
            <div className="messages">
              <UserBubble>Объясни выражение wiggle</UserBubble>
              <AssistantBubble>Выражение <code style={{background:'var(--surface-2)',padding:'1px 5px',borderRadius:4,fontFamily:'var(--font-mono)',fontSize:12}}>wiggle(freq, amp)</code> добавляет случайные отклонения свойству. Первый параметр — частота, второй — амплитуда.</AssistantBubble>
            </div>
            <div style={{position:'relative'}}>
              <Composer value="Сделай камеру более живой" onChange={()=>{}} onSubmit={()=>{}}
                        status="idle" model="Sonnet 4.6" thinking="Medium"
                        onModel={()=>{}} onThinking={()=>{}} />
              {/* Static popover overlay */}
              <div style={{position:'absolute', right: 20, bottom: 60, zIndex: 100}}>
                <div className="popover" style={{position:'static'}}>
                  <div className="pop-section">
                    <div className="pop-label">Модель</div>
                    <button className="pop-row active"><IconSparkles size={13}/><span>Sonnet 4.6</span><IconCheck size={12} style={{marginLeft:'auto'}}/></button>
                    <button className="pop-row"><IconSparkles size={13}/><span>Opus 4.6</span></button>
                    <button className="pop-row"><IconSparkles size={13}/><span>Haiku 4.5</span></button>
                  </div>
                  <div className="pop-divider"/>
                  <div className="pop-section">
                    <div className="pop-label">Уровень рассуждения</div>
                    <button className="pop-row"><span className="th-dot" data-level="off"/><span>Off</span></button>
                    <button className="pop-row"><span className="th-dot" data-level="low"/><span>Low</span></button>
                    <button className="pop-row active"><span className="th-dot" data-level="medium"/><span>Medium</span><IconCheck size={12} style={{marginLeft:'auto'}}/></button>
                    <button className="pop-row"><span className="th-dot" data-level="high"/><span>High</span></button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 08 · Sidebar collapsed ──
function Screen08() {
  return (
    <PanelFrame>
      <div className="app">
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={false} onCollapse={()=>{}} />
        <div className="body sidebar-collapsed">
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
          <section className="chat">
            <div className="messages">
              <UserBubble>Создай 5 текстовых слоёв с заголовками из CSV</UserBubble>
              <AssistantBubble>Прочитал CSV. Создаю 5 текстовых слоёв с авто-расстановкой по сетке 3×2.</AssistantBubble>
              <ToolCard title="Чтение файла titles.csv" state="done" expanded={false} onExpand={()=>{}} />
              <ToolCard title="Создание текстовых слоёв" state="done" expanded={false} onExpand={()=>{}} />
              <AssistantBubble>Готово. Создано 5 слоёв в композиции «Titles».</AssistantBubble>
            </div>
            <Composer value="" onChange={()=>{}} onSubmit={()=>{}}
                      status="idle" model="Sonnet 4.6" thinking="Medium"
                      onModel={()=>{}} onThinking={()=>{}} />
          </section>
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 09 · Drawer overlay (responsive) ──
function Screen09() {
  return (
    <PanelFrame>
      <div className="app" style={{position:'relative'}}>
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={false} onCollapse={()=>{}} />
        <div className="body sidebar-collapsed">
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
          <section className="chat">
            <div className="messages">
              <UserBubble>Что в текущей композиции?</UserBubble>
              <AssistantBubble>Сейчас прочитаю состав композиции «Main_1080p»…</AssistantBubble>
            </div>
            <Composer value="" onChange={()=>{}} onSubmit={()=>{}}
                      status="streaming" model="Sonnet 4.6" thinking="Medium"
                      onModel={()=>{}} onThinking={()=>{}} />
          </section>
        </div>
        {/* Drawer overlay */}
        <div style={{position:'absolute', inset:0, top: 'var(--topbar-h)', background:'rgba(0,0,0,0.5)', backdropFilter: 'blur(2px)', zIndex: 30}} />
        <div style={{position:'absolute', left:0, top:'var(--topbar-h)', bottom:0, width: 240, zIndex: 31, boxShadow: 'var(--shadow-drawer)'}}>
          <Sidebar provider="anthropic" onProviderChange={()=>{}} />
        </div>
      </div>
    </PanelFrame>
  );
}

// ── 10 · Provider tab tooltip ──
function Screen10() {
  return (
    <PanelFrame>
      <div className="app">
        <TopBar onToggleSidebar={()=>{}} sidebarOpen={true} onCollapse={()=>{}} />
        <div className="body">
          <aside className="sidebar" aria-label="Settings">
            <SidebarSection label="API провайдер">
              {/* Static tabs with tooltip on Gemini — no version pills */}
              <div className="tabs-wrap">
                <div className="tabs" role="tablist">
                  <button className="tab active">Anthropic</button>
                  <div className="tt-wrap" style={{display:'inline-flex', position:'relative'}}>
                    <button className="tab disabled">Gemini</button>
                    <div className="tt" style={{opacity: 1}}>Появится позже</div>
                  </div>
                  <button className="tab disabled">OpenAI</button>
                  <button className="tab disabled">Local</button>
                </div>
                <input type="range" className="tabs-scroller" min="0" max="100" defaultValue="0" aria-label="Прокрутить провайдеров" />
              </div>
              <AccountCard email="" />
            </SidebarSection>
            <SidebarSection label="Действия">
              <SidebarRow icon={<IconPlus size={16}/>}>Новый чат</SidebarRow>
              <SidebarRow icon={<IconTrash size={16}/>}>Очистить чат</SidebarRow>
              <SidebarRow icon={<IconLogout size={16}/>} danger>Выйти</SidebarRow>
            </SidebarSection>
            <SidebarSection label="Сохранённые скрипты">
              <div className="empty-pill">Появится в v1.x</div>
            </SidebarSection>
          </aside>
          <section className="chat">
            <div className="messages">
              <EmptyState onPick={()=>{}} />
            </div>
            <Composer value="" onChange={()=>{}} onSubmit={()=>{}}
                      status="idle" model="Sonnet 4.6" thinking="Medium"
                      onModel={()=>{}} onThinking={()=>{}} />
          </section>
        </div>
      </div>
    </PanelFrame>
  );
}

Object.assign(window, { Screen01, Screen02, Screen03, Screen04, Screen06, Screen07, Screen08, Screen09, Screen10, PanelFrame });
