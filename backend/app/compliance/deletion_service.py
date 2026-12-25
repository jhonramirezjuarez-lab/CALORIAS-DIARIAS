"""
Borrado real de cuenta in-app y vía URL pública `/delete-account` (Bloqueante Día 1).

Cumple simultáneamente:
- Derechos ARCO / Cancelación bajo NLFPDPPP 2025 (SABG).
- Política de Google Play Store que exige una URL pública funcional de eliminación
  de cuenta accesible aunque el usuario ya haya desinstalado la app.
"""

from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import httpx
from fastapi import HTTPException, status
from pydantic import BaseModel, Field

from app.core.config import Settings
from app.core.database import InMemoryStore


class AccountDeleteResult(BaseModel):
    deleted: bool
    channel: str
    message: str


class PublicDeleteRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)


class PublicDeleteConfirm(BaseModel):
    token: str = Field(min_length=16, max_length=128)


async def _delete_supabase_auth_user(user_id: str, settings: Settings) -> None:
    if not settings.supabase_url or not settings.supabase_service_role_key:
        return
    url = f"{settings.supabase_url.rstrip('/')}/auth/v1/admin/users/{user_id}"
    headers = {
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
        "apikey": settings.supabase_service_role_key,
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.delete(url, headers=headers)
    if resp.status_code not in (200, 204, 404):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="No se pudo completar el borrado en el proveedor de identidad.",
        )


async def execute_account_deletion(
    *,
    user_id: str,
    channel: str,
    store: InMemoryStore,
    settings: Settings,
) -> AccountDeleteResult:
    await _delete_supabase_auth_user(user_id, settings)
    store.delete_user_all_data(user_id=user_id, channel=channel)
    return AccountDeleteResult(
        deleted=True,
        channel=channel,
        message="Tu cuenta y todos tus datos personales han sido eliminados de forma permanente.",
    )


def create_public_deletion_token(
    *,
    email: str,
    store: InMemoryStore,
    user_id_override: Optional[str] = None,
) -> str:
    """Genera un token temporal de un solo uso para confirmar borrado desde `/delete-account`."""
    token = secrets.token_urlsafe(32)
    store.public_deletion_tokens[token] = {
        "email": email.strip().lower(),
        "user_id": user_id_override or f"email:{email.strip().lower()}",
        "expires_at": datetime.now(timezone.utc) + timedelta(minutes=30),
    }
    return token


async def confirm_public_deletion(
    *,
    token: str,
    store: InMemoryStore,
    settings: Settings,
) -> AccountDeleteResult:
    entry = store.public_deletion_tokens.pop(token, None)
    if not entry or datetime.now(timezone.utc) > entry["expires_at"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El enlace de confirmación expiró o no es válido.",
        )
    return await execute_account_deletion(
        user_id=entry["user_id"],
        channel="web_public",
        store=store,
        settings=settings,
    )


PUBLIC_DELETE_PAGE_HTML = """<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Eliminar cuenta — Calorías Diarias</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f1f5f9; margin: 0; padding: 24px; }
    .card { max-width: 480px; margin: 32px auto; background: #1e293b; border-radius: 16px; padding: 24px; border: 1px solid #334155; }
    h1 { font-size: 1.25rem; margin-top: 0; }
    p, li { color: #cbd5e1; line-height: 1.5; font-size: 0.94rem; }
    label { display: block; margin: 14px 0 6px; font-weight: 600; font-size: 0.88rem; }
    input { width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; }
    button { margin-top: 14px; width: 100%; padding: 12px; border: none; border-radius: 10px; background: #ef4444; color: #fff; font-weight: 700; cursor: pointer; }
    .note { margin-top: 14px; font-size: 0.82rem; color: #94a3b8; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Eliminación permanente de cuenta y datos</h1>
    <p>Conforme a la <strong>NLFPDPPP 2025</strong>, puedes solicitar la cancelación total de tu cuenta aunque ya hayas desinstalado la aplicación:</p>
    <ul>
      <li>Se eliminan tu perfil, registros de comidas, agua, peso, recetas, alimentos propios y consentimientos.</li>
      <li>El borrado es irreversible y se ejecuta de forma inmediata tras confirmar tu correo.</li>
    </ul>
    <form id="del-form">
      <label for="email">Correo registrado en tu cuenta</label>
      <input id="email" type="email" required placeholder="tu@correo.com" />
      <button type="submit">Solicitar enlace de eliminación</button>
    </form>
    <p id="status" class="note">Esta aplicación no es un dispositivo médico.</p>
  </main>
  <script>
    document.getElementById('del-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('email').value;
      const res = await fetch('/delete-account/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const data = await res.json();
      document.getElementById('status').textContent = data.message || 'Solicitud procesada.';
    });
  </script>
</body>
</html>
"""
