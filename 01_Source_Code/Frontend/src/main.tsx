import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import './index.css';
import './design/samvadTokens.css';
import './design/theme.css';

// Lightweight global tactile tap feedback so every button click gives unmistakable visual pulse
document.addEventListener(
  'pointerdown',
  (ev) => {
    const target = ev.target as HTMLElement | null;
    const btn = target?.closest('button');
    if (!btn || btn.disabled) return;
    btn.classList.remove('is-tapped');
    // Force reflow so rapid repeated taps re-trigger the pulse smoothly
    void btn.offsetWidth;
    btn.classList.add('is-tapped');
    window.setTimeout(() => btn.classList.remove('is-tapped'), 320);
  },
  { passive: true }
);

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
