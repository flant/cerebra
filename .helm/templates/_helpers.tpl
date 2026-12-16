{{- define "cerebra.name" -}}
{{- .Values.nameOverride | default .Chart.Name -}}
{{- end }}

{{- define "cerebra.labels" -}}
app: {{ include "cerebra.name" . }}
{{- end }}

{{- /* Name of the Deckhouse DexClient CR this chart deploys, and of the
   Secret its dex-controller auto-provisions (`dex-client-<name>`). */ -}}
{{- define "cerebra.dexClientName" -}}
dex-{{ include "cerebra.name" . }}
{{- end }}

{{- define "cerebra.dexClientSecretName" -}}
dex-client-{{ include "cerebra.dexClientName" . }}
{{- end }}

{{- /* Dex clients already register /auth/callback. New providers use their own paths. */ -}}
{{- define "cerebra.oidcRedirectUrl" -}}
{{- $path := "/auth/callback" -}}
{{- if ne .provider "dex" -}}
{{- $path = printf "/auth/%s/callback" .provider -}}
{{- end -}}
{{ printf "https://%s%s" (required "ingress.host" .host) $path }}
{{- end }}

{{- define "cerebra.deployDexClient" -}}
{{- with .Values.auth.dex -}}
{{- if dig "deployDexClient" true . -}}true{{- end -}}
{{- end -}}
{{- end }}

{{- define "cerebra.image" -}}
{{- $repo := required "image.repository is required" .Values.image.repository -}}
{{- $tag := default .Chart.AppVersion .Values.image.tag | toString -}}
{{- if not (regexMatch "^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$" $tag) -}}
{{- fail "image.tag or appVersion must be a valid container tag" -}}
{{- end -}}
{{- printf "%s:%s" $repo $tag -}}
{{- end }}
