import { createRoot } from 'react-dom/client';
import { App } from './App';
import { useStore } from './store';
import './base.css';
import './styles.css';

// debug hooks for automated testing (tools/drive.mjs)
(window as any).__exr = { useStore, addPaths: () => import('./App').then((m) => m.addPaths), batch: () => import('./exr/batch'), client: () => import('./exr/client') };

createRoot(document.getElementById('root')!).render(<App />);
