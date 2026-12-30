import React from 'react';
import { createRoot } from 'react-dom/client';
import { Scoreboard } from './Scoreboard';
import './index.css';

createRoot(document.getElementById('root')!).render(<React.StrictMode><Scoreboard /></React.StrictMode>);
