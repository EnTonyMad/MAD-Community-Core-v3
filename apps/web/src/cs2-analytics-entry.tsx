import React from 'react';
import { createRoot } from 'react-dom/client';
import { Cs2AnalyticsView } from './cs2-analytics-view';
import './style.css';
import './cs2-analytics.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing CS2 analytics root');
createRoot(root).render(<Cs2AnalyticsView />);
