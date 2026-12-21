import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { EnrollmentPage } from './pages/EnrollmentPage';

const AccountApp = lazy(() => import('./AccountApp'));
const RecoveryPortalPage = lazy(() =>
  import('./pages/RecoveryPortalPage').then((m) => ({ default: m.RecoveryPortalPage }))
);

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/enroll" element={<EnrollmentPage />} />
        <Route path="/recover" element={
          <Suspense fallback={<div role="status" className="p-6">Loading Aevum…</div>}>
            <RecoveryPortalPage />
          </Suspense>
        } />
        <Route path="*" element={
          <Suspense fallback={<div role="status" className="p-6">Loading Aevum…</div>}>
            <AccountApp />
          </Suspense>
        } />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
