import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './ErrorBoundary';
import { initAuth } from './auth';
import { t, useLanguage } from './i18n';
import { applyTheme } from './theme';
import { initInstallableApp } from './installApp';
import { adoptStoredOwner, storedProfile } from './offlineDb';
import { OfflineApp } from './OfflineApp';
import './styles.css';

applyTheme();
initInstallableApp();

/** Remounts the app when the language changes, so every label is rendered again without a page reload. */
function Root() {
  const language = useLanguage();
  return (
    <ErrorBoundary>
      <App key={language} />
    </ErrorBoundary>
  );
}

const root = createRoot(document.getElementById('root')!);

/** Without a connection, the last signed-in user (within 7 days) gets offline field mode instead of the login page. */
function startOffline(): boolean {
  const profile = storedProfile();
  if (!profile) return false;
  adoptStoredOwner(profile);
  root.render(<StrictMode><OfflineApp profile={profile} /></StrictMode>);
  return true;
}

if (!(new URLSearchParams(window.location.search).has('offline') || !navigator.onLine) || !startOffline()) {
  initAuth().then(
    () =>
      root.render(
        <StrictMode>
          <Root />
        </StrictMode>,
      ),
    () => startOffline() || root.render(<p className="error">{t("Could not reach the login service.")}</p>),
  );
}
