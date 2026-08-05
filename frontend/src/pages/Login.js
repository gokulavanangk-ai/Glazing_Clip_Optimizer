import { useState } from "react";
import { Link, useNavigate, useLocation, useSearchParams } from "react-router-dom";
import axios from "axios";
import { useAuth } from "../context/AuthContext";
import PasswordInput from "../comp/PasswordInput";
import GoogleIcon from "../comp/GoogleIcon";

import { API } from "../config";

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { login } = useAuth();

  const registeredEmail = location.state?.registeredEmail || "";
  const oauthError = searchParams.get("error");

  const [email, setEmail]       = useState(registeredEmail);
  const [password, setPassword] = useState("");
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setError("");
    setLoading(true);
    try {
      const res = await axios.post(`${API}/auth/login`, { email, password });
      login(res.data.token, res.data.user);
      navigate("/");
    } catch (err) {
      setError(err.response?.data?.error || "Login failed. Check your credentials.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-box">
        {/* Brand */}
        <div className="auth-brand">
          <div className="brand-icon">✂</div>
          <span className="auth-brand-name">GlazingClip</span>
        </div>

        <h1 className="auth-title">Welcome back</h1>
        <p className="auth-sub">Sign in to your account to continue</p>

        {registeredEmail && !error && (
          <div className="alert alert-success" role="status">
            <span>✅</span> Account created! Sign in with your password.
          </div>
        )}

        {error && (
          <div className="alert alert-danger" role="alert">
            <span>⚠</span> {error}
          </div>
        )}

        {!error && oauthError && (
          <div className="alert alert-danger" role="alert">
            <span>⚠</span> Google sign-in failed. Please try again or use your email and password.
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form">
          <div className="auth-field">
            <label className="field-label" htmlFor="login-email">Email Address</label>
            <input
              id="login-email"
              type="email"
              className="gco-input"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus={!registeredEmail}
            />
          </div>

          <div className="auth-field">
            <label className="field-label" htmlFor="login-password">Password</label>
            <PasswordInput
              id="login-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoFocus={!!registeredEmail}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary w-full"
            style={{ marginTop: "var(--space-3)", height: 44 }}
            disabled={loading}
          >
            {loading ? (
              <>
                <span className="btn-spinner" />
                Signing in…
              </>
            ) : (
              "Sign In →"
            )}
          </button>
        </form>

        <div className="auth-divider">
          <span>or</span>
        </div>

        <a
          href={`${API}/auth/google`}
          className="btn btn-outline w-full"
          style={{ height: 44 }}
        >
          <GoogleIcon />
          Continue with Google
        </a>

        <p className="auth-footer">
          Don't have an account?{" "}
          <Link to="/signup" className="auth-link">Create one</Link>
        </p>
      </div>
    </div>
  );
}

