// Runs before first paint (external file: the CSP allows only same-origin scripts) so there is no
// flash of the wrong theme. Light is the default; dark only when the user chose it.
// Keep in sync with src/state/theme.ts.
(function () {
  try {
    var dark = localStorage.getItem('truppermd.theme') === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  } catch (e) {}
})();
