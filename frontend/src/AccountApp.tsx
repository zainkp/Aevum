import { Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute, PublicOnlyRoute } from './components/RouteGuards';
import { AuthProvider } from './context/AuthContext';
import { EncryptionProvider } from './context/EncryptionContext';
import { VaultProvider } from './context/VaultContext';
import { WalletProvider } from './context/WalletContext';
import { ActivityPage } from './pages/ActivityPage';
import { AddAssetPage } from './pages/AddAssetPage';
import { BeneficiariesPage } from './pages/BeneficiariesPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { InheritancePage } from './pages/InheritancePage';
import { LoginPage } from './pages/LoginPage';
import { MyVaultPage } from './pages/MyVaultPage';
import { OverviewPage } from './pages/OverviewPage';
import { RecoverySettingsPage } from './pages/RecoverySettingsPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SignupPage } from './pages/SignupPage';

export default function AccountApp() {
  return (
    <AuthProvider>
      <VaultProvider>
        <WalletProvider>
          <Routes>
            {/* Public-only auth routes (redirect authenticated users to /) */}
            <Route element={<PublicOnlyRoute />}>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/signup" element={<SignupPage />} />
            </Route>

            {/* Public password recovery routes */}
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />

            {/* Protected application routes */}
            <Route element={<EncryptionProvider><ProtectedRoute /></EncryptionProvider>}>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/vault" element={<MyVaultPage />} />
              <Route path="/vault/new" element={<AddAssetPage />} />
              <Route path="/inheritance" element={<InheritancePage />} />
              <Route path="/beneficiaries" element={<BeneficiariesPage />} />
              <Route path="/recovery" element={<RecoverySettingsPage />} />
              <Route path="/activity" element={<ActivityPage />} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </WalletProvider>
      </VaultProvider>
    </AuthProvider>
  );
}
