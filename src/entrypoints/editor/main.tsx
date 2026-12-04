import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/styles/main.css';
import { EditorPage } from '@/components/EditorPage';

const params = new URLSearchParams(window.location.search);
const docId = params.get('docId');
const container = document.getElementById('root');
if (container) {
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <EditorPage docId={docId} />
    </React.StrictMode>,
  );
}
