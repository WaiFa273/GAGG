import { useEffect, useRef, useState } from 'react';
import { HashRouter, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import Home from './pages/Home';
import Course from './pages/Course';
import Practice from './pages/Practice';
import Wrong from './pages/Wrong';
import Settings from './pages/Settings';
import PackSettings from './pages/PackSettings';
import QuestionEdit from './pages/QuestionEdit';
import Recite from './pages/Recite';
import AIRecord from './pages/AIRecord';

function Tabs() {
  const { pathname } = useLocation();
  if (pathname.startsWith('/practice')) return null;
  return (
    <nav className="tabbar">
      <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : '')}>
        <span className="ic">▤</span>
        题库
      </NavLink>
      <NavLink to="/wrong" className={({ isActive }) => (isActive ? 'active' : '')}>
        <span className="ic">✗</span>
        错题
      </NavLink>
      <NavLink to="/settings" className={({ isActive }) => (isActive ? 'active' : '')}>
        <span className="ic">⚙</span>
        设置
      </NavLink>
    </nav>
  );
}

/** 安卓返回键的上一级映射：直接进入某页时 history 里没有上一页，不能靠 nav(-1) */
function parentOf(pathname: string): string | null {
  if (pathname.startsWith('/practice/')) {
    const packId = pathname.split('/')[2];
    return packId ? `/course/${packId}` : '/';
  }
  if (pathname.startsWith('/course/')) return '/';
  if (pathname === '/wrong' || pathname === '/settings') return '/';
  return null;
}

function BackHandler() {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [hint, setHint] = useState(false);
  const lastPress = useRef(0);
  const lastResume = useRef(0);

  // 从系统界面（如文件选择器）返回 App 时，偶发会补一次 backButton 事件，短暂忽略
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const sub = CapApp.addListener('resume', () => {
      lastResume.current = Date.now();
    });
    return () => void sub.then((h) => h.remove());
  }, []);

  // 提示 1.8 秒后自动消失；独立 effect，避免被路由变化的 cleanup 连带清掉
  useEffect(() => {
    if (!hint) return;
    const t = window.setTimeout(() => setHint(false), 1800);
    return () => window.clearTimeout(t);
  }, [hint]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let dispose: (() => void) | null = null;
    CapApp.addListener('backButton', () => {
      // 刚从系统界面回来：这不是用户按的返回键
      if (Date.now() - lastResume.current < 1500) return;

      const parent = parentOf(pathname);
      if (parent) {
        nav(parent);
        return;
      }
      // 已在首页：1.8 秒内连按两次才退出
      const now = Date.now();
      if (now - lastPress.current < 1800) {
        void CapApp.exitApp();
        return;
      }
      lastPress.current = now;
      setHint(true);
    }).then((h) => {
      dispose = () => void h.remove();
    });

    return () => {
      dispose?.();
    };
  }, [pathname, nav]);

  if (!hint) return null;
  return <div className="exit-hint">再按一次退出</div>;
}

export function App() {
  return (
    <HashRouter>
      <BackHandler />
      <div className="app">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/course/:packId" element={<Course />} />
          <Route path="/pack/:packId/settings" element={<PackSettings />} />
          <Route path="/edit/:packId/:qid" element={<QuestionEdit />} />
          <Route path="/recite/:packId/:no" element={<Recite />} />
          <Route path="/ai/:packId" element={<AIRecord />} />
          <Route path="/practice/:packId/:no" element={<Practice />} />
          <Route path="/wrong" element={<Wrong />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </div>
      <Tabs />
    </HashRouter>
  );
}
