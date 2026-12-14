  import { createRoot } from "react-dom/client";
  import App from "./app/App.tsx";
  import "./styles/os.css";

  // 홈 화면 앱에서 화면이 시계 줄 밑까지 올라가 있으면(아이패드가 그 자리를 흐리게 덮음) 그만큼 내려서 시작 — 2026-12-14 사용자 '상단 흐리게 없애달라고'
  function statusBarPad() {
    const nav = navigator as Navigator & { standalone?: boolean };
    const app = nav.standalone === true || matchMedia("(display-mode: standalone)").matches;
    const tall = matchMedia("(orientation: portrait)").matches ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    const under = app && window.innerHeight >= tall - 2;
    document.documentElement.style.setProperty("--sb-pad", under ? "32px" : "0px");
  }
  statusBarPad();
  addEventListener("resize", statusBarPad);
  addEventListener("orientationchange", () => setTimeout(statusBarPad, 300));

  // 사파리(홈 화면 앱 아님)에서는 처음 화면을 누를 때 기기 전체 화면으로 — 시계·배터리 줄이 안 보이게(2026-12-14 사용자 그림 '1번처럼')
  function firstTouchFull() {
    const nav = navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true || matchMedia("(display-mode: standalone)").matches) return;
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    const d = document as Document & { webkitFullscreenElement?: Element };
    if (!el.requestFullscreen && !el.webkitRequestFullscreen) return;
    const go = () => {
      if (document.fullscreenElement || d.webkitFullscreenElement) return;
      try { const p = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.(); (p as Promise<void> | undefined)?.catch?.(() => {}); } catch { /* 허락 안 되면 그대로 */ }
    };
    addEventListener("pointerup", go, { once: true, capture: true });
  }
  firstTouchFull();

  createRoot(document.getElementById("root")!).render(<App />);
