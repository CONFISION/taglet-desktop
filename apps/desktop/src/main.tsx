import React from 'react';
import ReactDOM from 'react-dom/client';
import { CaptureWindow } from './windows/CaptureWindow';
import { StickyNoteWindow } from './windows/StickyNoteWindow';
import { SettingsWindow } from './windows/SettingsWindow';
import './styles.css';

const params = new URLSearchParams(window.location.search);
const view = params.get('view') ?? 'capture';
const file = params.get('file') ?? 'INBOX.md';

// Suppress default browser context menu outside editable inputs so the app feels native
document.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return;
  }
  e.preventDefault();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {view === 'note' ? (
      <StickyNoteWindow file={file} />
    ) : view === 'settings' ? (
      <SettingsWindow />
    ) : (
      <CaptureWindow />
    )}
  </React.StrictMode>
);
