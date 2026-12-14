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

  createRoot(document.getElementById("root")!).render(<App />);
