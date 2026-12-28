import { useEffect } from 'react';
import { CalibrationScreen } from './components/CalibrationScreen.tsx';
import { MainMenu } from './components/MainMenu.tsx';
import { invitation, OnlineScreen } from './components/OnlineScreen.tsx';
import { PauseOverlay, ResultsScreen } from './components/Overlays.tsx';
import { SettingsScreen } from './components/SettingsScreen.tsx';
import { VisionPanel } from './components/VisionPanel.tsx';
import { GameScene } from './game/GameScene.tsx';
import { useGame } from './game/store.ts';

export function App() {
  const screen = useGame((s) => s.screen);
  const paused = useGame((s) => s.paused);
  const showVision = useGame((s) => s.settings.showVision && s.inputMode === 'hand');
  useEffect(() => {
    if (invitation()) useGame.getState().set({ screen: 'online', home: 'online' });
  }, []);
  return (
    <main className="relative h-full w-full overflow-hidden">
      <GameScene />
      {screen === 'menu' && <MainMenu />}
      {screen === 'online' && <OnlineScreen />}
      {screen === 'calibration' && <CalibrationScreen />}
      {screen === 'settings' && <SettingsScreen />}
      {screen === 'playing' && paused && <PauseOverlay reason={paused} />}
      {screen === 'results' && <ResultsScreen />}
      {screen === 'playing' && showVision && <VisionPanel />}
    </main>
  );
}
