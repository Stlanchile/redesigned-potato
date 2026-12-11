import { createRoot } from 'react-dom/client';
import { SwarmWorkspace } from './SwarmWorkspace';
import { LiveWorkspace } from './LiveWorkspace';
import './swarm.css';

createRoot(document.getElementById('root')).render(new URLSearchParams(location.search).get('mode') === 'live' ? <LiveWorkspace/> : <SwarmWorkspace />);
