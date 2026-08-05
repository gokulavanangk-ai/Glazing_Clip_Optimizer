import React, { Suspense } from "react";
import { Routes, Route } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import ProtectedRoute from "./comp/ProtectedRoute";
import Navbar from "./comp/navbar";

import "./index.css";
import "./App.css";

const Optimizer = React.lazy(() => import("./optimizer"));
const History   = React.lazy(() => import("./history"));
const Login         = React.lazy(() => import("./pages/Login"));
const Signup        = React.lazy(() => import("./pages/Signup"));
const OAuthSuccess  = React.lazy(() => import("./pages/OAuthSuccess"));
const Profile       = React.lazy(() => import("./pages/Profile"));
const Blueprint = React.lazy(() => import("./pages/Blueprint"));
const Admin     = React.lazy(() => import("./pages/Admin"));

function App() {
  return (
    <AuthProvider>
      <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
        <Navbar />
        <Suspense fallback={<div className="gco-page" style={{display: 'flex', justifyContent: 'center', paddingTop: '50px'}}><div className="btn-spinner" style={{width: 30, height: 30, borderWidth: 3, borderColor: 'var(--primary) transparent transparent transparent'}}></div></div>}>
          <Routes>
            {/* Public routes */}
            <Route path="/login"  element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/oauth-success" element={<OAuthSuccess />} />

            {/* Protected routes */}
            <Route path="/" element={
              <ProtectedRoute><Optimizer /></ProtectedRoute>
            } />
            <Route path="/history" element={
              <ProtectedRoute><History /></ProtectedRoute>
            } />
            <Route path="/profile" element={
              <ProtectedRoute><Profile /></ProtectedRoute>
            } />
            <Route path="/blueprint/:id" element={
              <ProtectedRoute><Blueprint /></ProtectedRoute>
            } />

            {/* Admin only */}
            <Route path="/admin" element={
              <ProtectedRoute adminOnly><Admin /></ProtectedRoute>
            } />
          </Routes>
        </Suspense>
      </div>
    </AuthProvider>
  );
}

export default App;