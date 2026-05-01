// Привязка ползунка под .tabs к их горизонтальному скроллу.
// Двигаешь thumb — табы прокручиваются. Скроллишь табы — thumb едет.
(function () {
  function bind(wrap) {
    const tabs = wrap.querySelector('.tabs');
    const slider = wrap.querySelector('.tabs-scroller');
    if (!tabs || !slider) return;

    const sync = () => {
      const max = tabs.scrollWidth - tabs.clientWidth;
      // Если всё помещается — прячем ползунок целиком
      if (max <= 1) { slider.style.display = 'none'; return; }
      slider.style.display = '';
      const v = max > 0 ? (tabs.scrollLeft / max) * 100 : 0;
      slider.value = v;
    };

    slider.addEventListener('input', () => {
      const max = tabs.scrollWidth - tabs.clientWidth;
      tabs.scrollLeft = (slider.value / 100) * max;
    });
    tabs.addEventListener('scroll', sync, { passive: true });

    // первый sync + переоценка при resize
    sync();
    new ResizeObserver(sync).observe(tabs);
  }

  function init() {
    document.querySelectorAll('.tabs-wrap').forEach(bind);
  }

  // Re-bind при появлении новых .tabs-wrap (React mount-ит их асинхронно)
  const mo = new MutationObserver(() => init());
  mo.observe(document.body, { childList: true, subtree: true });
  // первый запуск после mount-а
  setTimeout(init, 50);
  setTimeout(init, 300);
})();
