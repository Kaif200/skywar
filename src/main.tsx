import { createRoot } from 'react-dom/client';
import { loadWorld } from './environment/world.ts';
import './index.css';

const root = createRoot(document.getElementById('root')!);
const Note = ({ children }: { children: string }) => <p className="grid h-full place-items-center p-8 text-center text-lg text-mist">{children}</p>;

root.render(<Note>Loading the landscape…</Note>);
try {
  await loadWorld(async (file) => {
    const reply = await fetch(`${import.meta.env.BASE_URL}terrain/${file}`);
    if (!reply.ok) throw new Error(`${file}: ${reply.status}`);
    return reply.arrayBuffer();
  });
  // The game places a jet as soon as it is imported, so the ground has to be there first.
  const { App } = await import('./App.tsx');
  root.render(<App />);
} catch (error) {
  console.error(error);
  root.render(<Note>The landscape could not be loaded. Run “npm run terrain”, then reload this page.</Note>);
}
