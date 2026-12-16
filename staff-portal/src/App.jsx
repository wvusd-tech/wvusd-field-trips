import React, { useState, useEffect, useCallback, useRef } from 'react';
import Navbar from './components/Navbar';
import LoginGate from './components/LoginGate';
import TeacherDashboard from './components/TeacherDashboard';
import ApproverDashboard from './components/ApproverDashboard';
import OpsDashboard from './components/OpsDashboard';
import { api, isSuperAdminEmail } from './api';

const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

function isJwtExpired(token) {
  if (!token || token.startsWith('DEV_MOCK_') || !token.includes('.')) return false;
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64));
    if (payload.exp && Date.now() >= payload.exp * 1000) {
      return true;
    }
  } catch (e) {
    return false;
  }
  return false;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [idToken, setIdToken] = useState(null);
  const [activeTab, setActiveTab] = useState('teacher'); // 'teacher' | 'approver' | 'ops'
  
  const [myTrips, setMyTrips] = useState([]);
  const [approverTrips, setApproverTrips] = useState([]);
  const [opsTrips, setOpsTrips] = useState([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState({ show: false, message: '', type: 'success' });

  const showToast = useCallback((message, type = 'success') => {
    setToast({ show: true, message, type });
    setTimeout(() => setToast({ show: false, message: '', type: 'success' }), 4000);
  }, []);

  const clearSession = useCallback((reasonMessage = "Signed out successfully.", toastType = 'success') => {
    localStorage.removeItem('wvusd_id_token');
    localStorage.removeItem('wvusd_user');
    localStorage.removeItem('wvusd_last_activity');
    setUser(null);
    setIdToken(null);
    setMyTrips([]);
    setApproverTrips([]);
    setOpsTrips([]);
    setActiveTab('teacher');
    if (reasonMessage) {
      showToast(reasonMessage, toastType);
    }
  }, [showToast]);

  // Check stored session login on mount
  useEffect(() => {
    const savedToken = localStorage.getItem('wvusd_id_token');
    const savedUser = localStorage.getItem('wvusd_user');
    const lastActivity = parseInt(localStorage.getItem('wvusd_last_activity') || '0', 10);

    if (savedToken && savedUser) {
      const inactiveTooLong = lastActivity > 0 && (Date.now() - lastActivity > INACTIVITY_TIMEOUT_MS);
      if (inactiveTooLong || isJwtExpired(savedToken)) {
        clearSession("Your session expired due to inactivity. Please sign in again.", 'error');
        return;
      }
      try {
        const parsed = JSON.parse(savedUser);
        localStorage.setItem('wvusd_last_activity', String(Date.now()));
        setUser(parsed);
        setIdToken(savedToken);
        if (parsed.roles?.isApprover) {
          setActiveTab('approver');
        }
      } catch (e) {
        localStorage.removeItem('wvusd_user');
      }
    }
  }, [clearSession]);

  // Fetch trips when logged in
  useEffect(() => {
    if (user && idToken) {
      loadData();
    }
  }, [user, idToken]);

  const loadData = async () => {
    setLoading(true);
    try {
      const isSuperAdmin = user?.roles?.isSuperAdmin || isSuperAdminEmail(user?.email);
      const isApprover = user?.roles?.isApprover || isSuperAdmin;
      const isOps = user?.roles?.isOpsSecretary || isSuperAdmin || 
                    (user?.email || '').toLowerCase().includes('opssecretary') || 
                    (user?.email || '').toLowerCase().includes('kwendland');

      const [teacherRes, approverRes, opsRes] = await Promise.allSettled([
        api.getMyTrips(),
        isApprover ? api.getApproverTrips() : Promise.resolve([]),
        isOps ? api.getOpsTrips() : Promise.resolve([])
      ]);

      if (teacherRes.status === 'fulfilled') {
        setMyTrips(teacherRes.value || []);
      }
      if (approverRes.status === 'fulfilled') {
        setApproverTrips(approverRes.value || []);
      }
      if (opsRes.status === 'fulfilled') {
        setOpsTrips(opsRes.value || []);
      }
    } catch (e) {
      console.warn("Error loading trips:", e);
    } finally {
      setLoading(false);
    }
  };

  const lastRefreshRef = useRef(0);

  // Listen for session expiration & 30-minute inactivity timeout
  useEffect(() => {
    const onSessionExpired = () => {
      clearSession("Session expired. Please sign in again.", 'error');
    };
    window.addEventListener('wvusd-session-expired', onSessionExpired);

    if (!user || !idToken) {
      return () => window.removeEventListener('wvusd-session-expired', onSessionExpired);
    }

    const touchActivity = () => {
      localStorage.setItem('wvusd_last_activity', String(Date.now()));
    };

    const activityEvents = ['mousedown', 'keydown', 'touchstart', 'scroll'];
    activityEvents.forEach(evt => window.addEventListener(evt, touchActivity, { passive: true }));
    touchActivity();

    const interval = setInterval(() => {
      const last = parseInt(localStorage.getItem('wvusd_last_activity') || '0', 10);
      if ((last > 0 && Date.now() - last > INACTIVITY_TIMEOUT_MS) || isJwtExpired(idToken)) {
        clearSession("Signed out after 30 minutes of inactivity. Please sign in again.", 'error');
      }
    }, 30000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const last = parseInt(localStorage.getItem('wvusd_last_activity') || '0', 10);
        if ((last > 0 && Date.now() - last > INACTIVITY_TIMEOUT_MS) || isJwtExpired(idToken)) {
          clearSession("Signed out after 30 minutes of inactivity. Please sign in again.", 'error');
          return;
        }
        touchActivity();
        // Refresh data if returning after > 60 seconds
        if (Date.now() - lastRefreshRef.current > 60000) {
          lastRefreshRef.current = Date.now();
          loadData();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('wvusd-session-expired', onSessionExpired);
      activityEvents.forEach(evt => window.removeEventListener(evt, touchActivity));
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearInterval(interval);
    };
  }, [user, idToken, clearSession]);

  const handleLoginSuccess = async (token, directUser = null) => {
    localStorage.setItem('wvusd_id_token', token);
    localStorage.setItem('wvusd_last_activity', String(Date.now()));
    setIdToken(token);

    if (directUser) {
      setUser(directUser);
      localStorage.setItem('wvusd_user', JSON.stringify(directUser));
      if (directUser.roles?.isApprover) setActiveTab('approver');
      showToast(`Welcome back, ${directUser.name}!`);
      return;
    }

    try {
      const authRes = await api.verifyToken(token);
      const authenticatedUser = authRes.user;
      setUser(authenticatedUser);
      localStorage.setItem('wvusd_user', JSON.stringify(authenticatedUser));
      if (authenticatedUser.roles?.isApprover || authenticatedUser.roles?.isSuperAdmin) setActiveTab('approver');
      showToast(`Signed in as ${authenticatedUser.email}`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleSignOut = () => {
    clearSession("Signed out successfully.");
  };

  const handleCreateTrip = async (formData) => {
    const res = await api.createRequest(formData);
    showToast(`Trip ${res.requestId} created and submitted!`);
    await loadData();
  };

  const handleUpdateTrip = async (requestId, formData) => {
    await api.updateRequest(requestId, formData);
    showToast(`Trip ${requestId} revised and resubmitted!`);
    await loadData();
  };

  const handleProcessApproval = async (requestId, decision, commentText) => {
    await api.processApproval(requestId, decision, commentText);
    showToast(`Decision recorded: ${decision}`);
    await loadData();
  };

  const actionableApprovalsCount = approverTrips.filter(t => t.canAct).length;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col text-slate-800">
      
      {/* Toast Notification */}
      {toast.show && (
        <div className={`fixed bottom-5 right-5 z-50 max-w-sm px-4 py-3 rounded-xl shadow-xl text-xs font-semibold flex items-center space-x-2 text-white transition transform ${
          toast.type === 'error' ? 'bg-red-600' : 'bg-slate-900 border border-slate-700'
        }`}>
          <span>{toast.message}</span>
        </div>
      )}

      {user ? (
        <>
          <Navbar 
            user={user} 
            activeTab={activeTab} 
            setActiveTab={setActiveTab} 
            onSignOut={handleSignOut}
            approverTripCount={actionableApprovalsCount}
          />

          <main className={`${activeTab === 'ops' ? 'max-w-screen-2xl mx-auto px-3 sm:px-6' : 'max-w-7xl mx-auto px-4 sm:px-6 lg:px-8'} py-6 sm:py-8 flex-1 w-full`}>
            {activeTab === 'teacher' && (
              <TeacherDashboard
                trips={myTrips}
                loading={loading}
                onRefresh={loadData}
                onCreateTrip={handleCreateTrip}
                onUpdateTrip={handleUpdateTrip}
                currentUser={user}
              />
            )}

            {activeTab === 'approver' && (user?.roles?.isApprover || user?.roles?.isSuperAdmin || isSuperAdminEmail(user?.email)) && (
              <ApproverDashboard
                trips={approverTrips}
                loading={loading}
                onRefresh={loadData}
                onProcessApproval={handleProcessApproval}
                currentUser={user}
              />
            )}

            {activeTab === 'ops' && (
              <OpsDashboard
                trips={opsTrips}
                onRefresh={loadData}
                currentUser={user}
                onSwitchView={() => setActiveTab('approver')}
              />
            )}
          </main>

          {/* District Footer */}
          <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-400">
            <div className="max-w-7xl mx-auto px-4">
              <p className="font-semibold text-slate-600">Walnut Valley Unified School District • Field Trip Management Portal</p>
              <p className="mt-1 text-[11px]">880 S. Lemon Ave., Walnut, CA 91789 • Connecting Google Apps Script, Sheets & Drive</p>
            </div>
          </footer>
        </>
      ) : (
        <LoginGate onLoginSuccess={handleLoginSuccess} />
      )}

    </div>
  );
}
