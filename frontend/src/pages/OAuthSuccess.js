import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import { useAuth } from "../context/AuthContext";
import { API } from "../config";
import { PKCE_VERIFIER_STORAGE_KEY, BASE64URL_43 } from "../utils/pkce";

export default function OAuthSuccess() {
  const navigate = useNavigate();
  const { login } = useAuth();
  const processed = useRef(false);

  useEffect(() => {
    if (processed.current) return;
    processed.current = true;

    const code = new URLSearchParams(window.location.search).get("code");
    let codeVerifier = null;
    try {
      codeVerifier = window.sessionStorage.getItem(PKCE_VERIFIER_STORAGE_KEY);
      window.sessionStorage.removeItem(PKCE_VERIFIER_STORAGE_KEY);
    } catch {
      codeVerifier = null;
    }

    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, document.title, "/oauth-success");
    }

    if (!code || !BASE64URL_43.test(code) || !codeVerifier || !BASE64URL_43.test(codeVerifier)) {
      navigate("/login?error=google_auth_failed", { replace: true });
      return;
    }

    axios
      .post(`${API}/auth/oauth/exchange`, { code, codeVerifier })
      .then((res) => {
        const { token: jwtToken, user } = res.data || {};
        if (!jwtToken || !user || !user.id) {
          throw new Error("Invalid exchange response");
        }
        login(jwtToken, user);
        navigate("/", { replace: true });
      })
      .catch(() => {
        navigate("/login?error=google_auth_failed", { replace: true });
      });
  }, [login, navigate]);

  return (
    <div className="auth-page">
      <div className="auth-box" style={{ textAlign: "center" }}>
        <div
          className="btn-spinner"
          style={{ width: 28, height: 28, borderWidth: 3 }}
          role="status"
          aria-label="Completing sign in"
        />
        <p className="auth-sub" style={{ marginTop: "var(--space-4)" }}>
          Completing sign in…
        </p>
      </div>
    </div>
  );
}
