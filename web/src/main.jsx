import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import DocsPage from './DocsPage.jsx';
import './styles.css';

const path = window.location.pathname;
const Page = path === '/docs' ? DocsPage : App;

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Page />
  </StrictMode>
);
