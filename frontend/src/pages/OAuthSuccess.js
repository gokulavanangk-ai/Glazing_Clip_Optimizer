import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export default function OAuthSuccess() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login, token, ready } = useAuth();
  const processed = useRef(false);

  // Validate the callback payload and store credentials via AuthContext.
  // Runs exactly once. Navigation is deferred to the effect below, which only
  // fires after `ready && token` are committed into context state — this
  // removes the race between the auth state update and router navigation.
  useEffect(() => {
    if (processed.current) return;
    processed.current = true;

    const tokenParam = searchParams.get("token");
    const userRaw = searchParams.get("user");

    if (!tokenParam || !userRaw) {
      navigate("/login?error=google_auth_failed", { replace: true });
      return;
    }

    try {
      const user = JSON.parse(decodeURIComponent(userRaw));
      if (!user || !user.id) throw new Error("Invalid user payload");
      login(tokenParam, user);
    } catch {
      navigate("/login?error=google_auth_failed", { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, login, navigate]);

  // Navigate to the authenticated home page only after the token has been
  // committed to context, so ProtectedRoute renders immediately with a user.
  useEffect(() => {
    if (processed.current && ready && token) {
      navigate("/", { replace: true });
    }
  }, [processed, ready, token, navigate]);

  return (
    <div className="auth-page">
      <div className="auth-box" style={{ textAlign: "center" }}>
        <div
          className="btn-spinner"
          style={{ width: 28, height: 28, borderWidth: 3 }}
        />
        <p className="auth-sub" style={{ marginTop: "var(--space-4)" }}>
          Completing sign in…
        </p>
      </div>
    </div>
  );
}
