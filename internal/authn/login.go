package authn

import (
	"html/template"
	"net/http"
	"net/url"
)

var loginPageTemplate = template.Must(template.New("login").Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{if .Error}}Sign in failed · Cerebra{{else}}Sign in · Cerebra{{end}}</title>
<style>
  /* Mirrors the dark theme of web/frontend/src/styles/tokens.css, the app's
     default. This page is served by the Go binary, not Vite, so it can't
     import them, nor see the theme picked in the app (localStorage): it is
     dark only. Change one, change both. --button-* are separate because white
     on the accent fill fails contrast, so the button text is dark.
     --border-interactive is the WCAG 1.4.11 border for inputs; --border
     stays for decorative edges. */
  :root {
    color-scheme: dark;
    --bg: #11161c;
    --card: #171d25;
    --border: #263040;
    --border-interactive: #5a6a80;
    --text: #dde3ea;
    --muted: #8795a7;
    --accent: #4fc3d9;
    --accent-hover: #7bd5e6;
    --button-bg: #4fc3d9;
    --button-text: #11161c;
    --error-bg: rgba(217, 106, 106, 0.08);
    --error-border: #d96a6a;
    --error-text: #d96a6a;
    /* The brandmark's three pupil chips. Mirrors --color-green/yellow/red in
       the frontend's tokens.css; literals because this template is rendered
       by Go and can't read the SPA's stylesheet. */
    --chip-green: #4caf7d;
    --chip-yellow: #d9a441;
    --chip-red: #d96a6a;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  .card {
    width: 100%;
    max-width: 440px;
    /* Keep room for the Keycloak outage message as the viewport narrows. */
    padding: 32px clamp(8px, 50vw - 168px, 32px);
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--card);
  }
  /* Mark above name, both centred: this is the page where where you're
     signing in, so the mark gets to be the focal point, unlike the topbar's
     side-by-side row. */
  .brand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    margin-bottom: 24px;
  }
  /* The pupil's three chips span 8 of the viewBox's 64 units, so bigger only
     makes them read clearer - no upper bound like the topbar's 64px. */
  .brandMark {
    width: 96px;
    height: 96px;
    flex-shrink: 0;
  }
  .brandText {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  /* Sizes track the --text-* scale in tokens.css; literals because this
     template can't read the frontend's custom properties. */
  .brandName {
    font-size: 28px;
    line-height: 34px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .version {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    line-height: 16px;
    color: var(--muted);
  }
  h1 {
    font-size: 15px;
    line-height: 24px;
    font-weight: 500;
    color: var(--muted);
    margin: 0 0 20px;
    text-align: center;
  }
  label {
    display: block;
    font-size: 12px;
    line-height: 16px;
    color: var(--muted);
    margin-bottom: 6px;
  }
  input {
    width: 100%;
    padding: 9px 11px;
    margin-bottom: 16px;
    border: 1px solid var(--border-interactive);
    border-radius: 6px;
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    line-height: 20px;
  }
  input:focus {
    outline: none;
    border-color: var(--accent);
  }
  button, .providerButton {
    width: 100%;
    padding: 10px;
    border: none;
    border-radius: 6px;
    background: var(--button-bg);
    color: var(--button-text);
    font-size: 13px;
    line-height: 20px;
    font-weight: 600;
    cursor: pointer;
  }
  button:hover, .providerButton:hover {
    background: var(--accent-hover);
    color: var(--bg);
  }
  form + .providers {
    margin-top: 12px;
  }
  .providers {
    display: grid;
    gap: 12px;
  }
  .providerButton {
    padding-block: 12px;
    text-align: center;
    text-decoration: none;
  }
  .providerButton.secondary {
    background: transparent;
    color: var(--text);
    box-shadow: inset 0 0 0 1px var(--border-interactive);
  }
  .providerButton.secondary:hover {
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .error {
    margin-bottom: 16px;
    padding: 9px 11px;
    border: 1px solid var(--error-border);
    border-radius: 6px;
    background: var(--error-bg);
    color: var(--error-text);
    font-size: 13px;
    line-height: 20px;
    text-align: center;
    overflow-wrap: anywhere;
  }
  @media (max-width: 349px) {
    .error {
      padding-inline: 5px;
      letter-spacing: -0.01em;
    }
  }
</style>
</head>
<body>
  <div class="card">
    <div class="brand">
      <!-- The "mark" variant of web/frontend/src/components/BrandMark.tsx.
           Hand-kept in sync: this page is rendered by Go before any React
           runs, so it can't use the component. -->
      <svg class="brandMark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <path d="M32 7a25 25 0 0 1 21.7 12.5M53.7 44.5A25 25 0 0 1 10.3 44.5M10.3 19.5A25 25 0 0 1 32 7"
          fill="none" stroke="var(--accent)" stroke-width="2.8" stroke-linecap="round" opacity="0.4"/>
        <path d="M12 32c5-10 11.5-15.5 20-15.5S47 22 52 32c-5 10-11.5 15.5-20 15.5S17 42 12 32z"
          fill="none" stroke="var(--accent)" stroke-width="3.4" stroke-linejoin="round"/>
        <rect x="24" y="28" width="5" height="8" rx="1.5" fill="var(--chip-green)"/>
        <rect x="30.5" y="28" width="5" height="8" rx="1.5" fill="var(--chip-yellow)"/>
        <rect x="37" y="28" width="5" height="8" rx="1.5" fill="var(--chip-red)"/>
      </svg>
      <span class="brandText">
        <span class="brandName">Cerebra</span>
        {{if .Version}}<span class="version">{{.Version}}</span>{{end}}
      </span>
    </div>
    <h1>Sign in to continue</h1>
    {{if .Error}}<div class="error" id="login-error" role="alert">{{.Error}}</div>{{end}}
    {{if .BasicAction}}
    <form method="post" action="{{.BasicAction}}">
      <label for="username">Username</label>
      <input type="text" id="username" name="username" value="{{.Username}}" autocomplete="username"
             {{if .Error}}aria-invalid="true" aria-describedby="login-error"{{else}}autofocus{{end}} required>
      <label for="password">Password</label>
      <input type="password" id="password" name="password" autocomplete="current-password"
             {{if .Error}}autofocus aria-invalid="true" aria-describedby="login-error"{{end}} required>
      <button type="submit">Sign in</button>
    </form>
    {{end}}
    {{if .Providers}}
    <div class="providers">
    {{range .Providers}}
    <a class="providerButton{{if $.BasicAction}} secondary{{end}}" href="{{.Action}}">Sign in with {{.Label}}</a>
    {{end}}
    </div>
    {{end}}
  </div>
</body>
</html>
`))

type loginPage struct {
	basic     bool
	providers []oidcProvider
	version   string
}

type loginProvider struct {
	Action string
	Label  string
}

type loginPageData struct {
	Error    string
	Username string
}

func (p loginPage) handleLogin(w http.ResponseWriter, r *http.Request) {
	p.render(w, http.StatusOK, sanitizeReturnTo(r.URL.Query().Get("returnTo")), loginPageData{})
}

func (p loginPage) render(w http.ResponseWriter, status int, returnTo string, data loginPageData) {
	view := struct {
		loginPageData
		Version     string
		BasicAction string
		Providers   []loginProvider
	}{loginPageData: data, Version: p.version}

	target := "?returnTo=" + url.QueryEscape(returnTo)
	if p.basic {
		view.BasicAction = "/auth/login" + target
	}
	for _, provider := range p.providers {
		view.Providers = append(view.Providers, loginProvider{
			Action: provider.loginPath() + target,
			Label:  provider.label,
		})
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = loginPageTemplate.Execute(w, view)
}
