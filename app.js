
/* Lokum Core site — tek görev: bölümler görünüre gelirken hafifçe yükselsin.
   (İmleç ışığı/dekor katmanları kaldırıldı; cihaz arayüzü süs istemez.) */
(function () {
  'use strict';
  var items = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) {
    // Gözlemci yoksa içerik görünmez kilitlenmesin: hepsi görünsün.
    items.forEach(function (el) { el.classList.add('visible'); });
    return;
  }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        io.unobserve(entry.target);
      }
    });
  }, { threshold: .12 });
  document.querySelectorAll('.reveal').forEach(function (el) { io.observe(el); });
})();
