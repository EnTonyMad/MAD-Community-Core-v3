import React from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
function App() { return <main><h1>MAD Community Core</h1><p>Technical foundation prototype</p></main>; }
createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
