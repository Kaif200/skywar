/** The connection to the server and the room we are in. Screens read `useOnline`. */
import { create } from 'zustand';
import { runtime } from '../game/runtime.ts';
import { useGame } from '../game/store.ts';
import { ServerClock } from './interpolation.ts';
import { OnlineMatch, type Row } from './match.ts';
import { type FromServer, type Result, type RoomInfo, type Setup, type ToServer, VERSION } from './protocol.ts';

export interface OnlineStore {
  status: 'off' | 'connecting' | 'joined' | 'reconnecting';
  room: RoomInfo | null;
  you: number;
  /** Something the player should read. */
  problem: string | null;
  scores: Row[];
  result: Result | null;
  ping: number;
}
export const useOnline = create<OnlineStore>()(() => ({ status: 'off', room: null, you: 0, problem: null, scores: [], result: null, ping: 0 }));

const SEAT = 'sky-warriors-seat';
/** Time between attempts to get back in, ms. Together shorter than the server keeps a seat. */
const RETRY = [300, 700, 1200, 2000, 3000, 4000, 5000];

const address = () => {
  const custom = import.meta.env?.VITE_SERVER as string | undefined;
  return custom || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
};

class Session {
  readonly clock = new ServerClock();
  match: OnlineMatch | null = null;
  private socket: WebSocket | null = null;
  private seat: { code: string; token: string } | null = null;
  private attempts = 0;
  private timer = 0;

  constructor() {
    // Changing aircraft in the lobby is seen by everybody.
    useGame.subscribe((s, prev) => {
      if (s.aircraft !== prev.aircraft || s.livery !== prev.livery || s.pilot !== prev.pilot) this.sendProfile();
    });
  }

  private set(patch: Partial<OnlineStore>) {
    useOnline.setState(patch);
  }
  private who() {
    const { pilot, aircraft, livery } = useGame.getState();
    return { name: pilot, aircraft, livery };
  }
  send = (m: ToServer) => {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m));
  };

  /** Opens a new room, or enters the one with this code. */
  enter(code: string | null) {
    this.hangUp();
    this.seat = null;
    if (code) {
      // After reloading the page our old seat is still waiting.
      try {
        const saved = JSON.parse(sessionStorage.getItem(SEAT) ?? 'null') as { code: string; token: string } | null;
        if (saved?.code === code.toUpperCase()) this.seat = saved;
      } catch {
        // A damaged note is as good as none.
      }
    }
    this.attempts = 0;
    this.set({ status: 'connecting', problem: null, result: null, scores: [] });
    this.connect(code);
  }

  private connect(code: string | null) {
    let answered = false;
    const socket = new WebSocket(address());
    this.socket = socket;
    socket.onopen = () => this.send({ t: 'join', v: VERSION, code, token: this.seat?.token, ...this.who() });
    socket.onmessage = (e) => {
      if (socket !== this.socket) return;
      answered = true;
      this.receive(JSON.parse(e.data as string) as FromServer);
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null;
      clearInterval(this.timer);
      if (this.seat && this.attempts < RETRY.length) {
        this.set({ status: 'reconnecting' });
        const { code: again } = this.seat;
        setTimeout(() => !this.socket && this.seat && this.connect(again), RETRY[this.attempts++]);
        return;
      }
      this.end(answered || this.seat ? 'The connection was lost.' : 'The game server is not running. Start it with "npm run online".');
    };
    // Asking the time also tells the server that we are still there.
    clearInterval(this.timer);
    let asked = 0;
    this.timer = window.setInterval(() => {
      // Quick questions at first, to agree on the time before the first dogfight.
      if (asked++ < 8 || asked % 8 === 0) this.send({ t: 'ping', c: performance.now() });
    }, 250);
  }

  private hangUp() {
    const { socket } = this;
    this.socket = null;
    clearInterval(this.timer);
    socket?.close();
  }

  /** Goes back to being alone. */
  private end(problem: string | null) {
    const flying = !!this.match;
    this.hangUp();
    this.seat = null;
    this.match = null;
    runtime.online = null;
    this.set({ status: 'off', room: null, you: 0, problem, result: null, scores: [] });
    const { screen, set } = useGame.getState();
    if (flying && (screen === 'playing' || screen === 'results')) set({ screen: 'online', paused: null, outcome: null });
  }

  leave() {
    this.send({ t: 'leave' });
    sessionStorage.removeItem(SEAT);
    this.end(null);
  }

  private sendProfile() {
    if (useOnline.getState().status === 'joined') this.send({ t: 'profile', ...this.who() });
  }
  setup(patch: Partial<Setup>) {
    const { room } = useOnline.getState();
    if (room) this.send({ t: 'setup', ...room.setup, ...patch });
  }
  ready(on: boolean) {
    this.send({ t: 'ready', on });
  }
  start() {
    this.send({ t: 'start' });
  }
  toLobby() {
    this.send({ t: 'lobby' });
  }
  /** What holding up a palm on the results screen means. */
  again() {
    const { room, you } = useOnline.getState();
    if (room?.host === you) this.start();
    else this.ready(true);
  }

  private receive(m: FromServer) {
    switch (m.t) {
      case 'pong':
        this.clock.add(m.c, performance.now(), m.s);
        this.set({ ping: Math.round(this.clock.ping) });
        break;
      case 'refused':
        this.end(m.text);
        break;
      case 'joined':
        this.seat = { code: m.room.code, token: m.token };
        sessionStorage.setItem(SEAT, JSON.stringify(this.seat));
        this.attempts = 0;
        this.set({ status: 'joined', you: m.you, room: m.room, problem: null });
        break;
      case 'room': {
        this.set({ room: m.room });
        const { screen, set } = useGame.getState();
        if (m.room.phase === 'lobby' && this.match) {
          this.match = null;
          runtime.online = null;
          if (screen === 'playing' || screen === 'results') set({ screen: 'online', paused: null, outcome: null });
        }
        break;
      }
      case 'begin': {
        const match = new OnlineMatch(m, useOnline.getState().you, this.clock, this.send);
        match.onChange = () => this.set({ scores: [...match.scores.values()] });
        const { inputMode, tracker, set } = useGame.getState();
        // Whoever has not turned the camera on in the lobby flies with the keyboard.
        if (!this.match && inputMode === 'hand' && tracker.status !== 'running' && tracker.status !== 'loading') set({ inputMode: 'keyboard' });
        this.match = match;
        this.set({ result: null, scores: [] });
        runtime.online = {
          scenario: () => match.scenario(),
          attach: (sim) => match.attach(sim),
          report: (dt) => match.report(dt),
          news: () => match.feed.filter((f) => match.sim && match.sim.elapsed - f.at < 7),
          again: () => this.again(),
          leave: () => this.leave(),
        };
        runtime.launch();
        break;
      }
      case 'over':
        this.set({ result: m.result });
        this.match?.finish(m.result);
        break;
      case 'invalid':
        break;
      default:
        this.match?.receive(m);
    }
  }
}

export const session = new Session();
if (import.meta.env?.DEV) Object.assign(window, { session, useOnline });
