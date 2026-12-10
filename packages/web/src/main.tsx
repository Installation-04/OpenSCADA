import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StoreContext } from './hooks';
import { LiveStore } from './store';
import './styles.css';

const proto = location.protocol === 'https:' ? 'wss' : 'ws';
const store = new LiveStore(`${proto}://${location.host}/ws/v1`);
store.start();

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <StoreContext.Provider value={store}>
      <App />
    </StoreContext.Provider>
  </StrictMode>,
);
