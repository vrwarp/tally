import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import App from '@/App';
import { TallyIntlProvider } from '@/i18n/TallyIntlProvider';
import '@/index.css';
import { watchWindowControls } from '@/lib/windowControls';

watchWindowControls();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element.');

createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      <TallyIntlProvider>
        <App />
      </TallyIntlProvider>
    </BrowserRouter>
  </StrictMode>,
);

/**
 * Update immediately rather than prompting.
 *
 * Counselors install Tally once and never think about it again; a "new version
 * available" dialog during a check-in queue is worse than a silent refresh on
 * the next load.
 */
const registerWorker = () => registerSW({ immediate: true });

/**
 * …except on a device's first visit, where there is nothing to update.
 *
 * Installing the worker downloads every screen and every language the app has,
 * about 300 kB gzipped on top of what the page itself needed, and it used to
 * start in the same moment as the first listeners and the roster call — on
 * church wifi, in competition with the names somebody is standing there waiting
 * for. A page no worker controls has no old version on screen, so it can wait
 * until those are in.
 */
const FIRST_INSTALL_DELAY_MS = 10_000;

if (navigator.serviceWorker && !navigator.serviceWorker.controller) {
  window.setTimeout(registerWorker, FIRST_INSTALL_DELAY_MS);
} else {
  registerWorker();
}
