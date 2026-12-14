import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@truppermd/doc-style/tokens.css';
import '@truppermd/doc-style/document.css';
import './fonts.ts';
import './styles.css';
import './trupeer.css';
import './theme-dark.css';
import { App } from './app/App.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
