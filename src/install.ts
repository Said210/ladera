// The option in the settings that puts the game among the apps of the device. Each browser has
// its own way: some let the page ask, on an iPhone it is up to the player, and the rest have none.

interface Asking extends Event { prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }> }

export function offerInstall(row: HTMLElement, button: HTMLElement, how: HTMLElement) {
  let asking: Asking | null = null;
  const isApp = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  // Only Safari and its relatives have this, false in a tab. Computers have their own menu for it.
  const isByHand = (navigator as { standalone?: boolean }).standalone === false && navigator.maxTouchPoints > 1;
  const show = () => {
    row.hidden = window !== window.top || isApp || !(asking || isByHand);
    if (row.hidden) how.hidden = true;
  };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // it is offered in the settings, not over the game
    asking = e as Asking;
    show();
  });
  window.addEventListener('appinstalled', () => { asking = null; show(); });
  button.addEventListener('click', () => {
    if (!asking) { how.hidden = !how.hidden; return; }
    void asking.prompt().catch(() => {}).then(show);
    asking = null; // the browser lets it be asked only once
  });
  show();
}
