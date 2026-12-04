import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { startUILogging } from './ui-logger.js';
import './styles.css';

// 尽早启动操作日志采集（在任何交互发生前挂上监听）
startUILogging();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
