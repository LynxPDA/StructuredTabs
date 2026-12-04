import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/styles/main.css';
import { App } from '@/components/App';

const container = document.getElementById('root');
if (container) {
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
