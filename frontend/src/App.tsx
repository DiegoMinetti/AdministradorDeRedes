import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from '@/lib/auth';
import { AuthGuard } from '@/components/AuthGuard';
import { Home } from './pages/Home';
import { Login } from './pages/Login';
import { MfaEnroll } from './pages/MfaEnroll';
import { Profile } from './pages/Profile';
import { Accounts } from './pages/Accounts';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/mfa/enroll" element={<AuthGuard><MfaEnroll /></AuthGuard>} />
          <Route path="/profile" element={<AuthGuard><Profile /></AuthGuard>} />
          <Route path="/accounts" element={<AuthGuard><Accounts /></AuthGuard>} />
          <Route path="/" element={<AuthGuard><Home /></AuthGuard>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
