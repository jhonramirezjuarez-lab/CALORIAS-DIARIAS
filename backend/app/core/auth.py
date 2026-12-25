"""
Verificación de identidad con Supabase Auth (Prioridad 1 — MVP).

Soporta:
1. Verificación local de JWT HS256 firmado por Supabase (`SUPABASE_JWT_SECRET`).
2. Verificación remota contra `/auth/v1/user` cuando se usa firma asimétrica (JWKS).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass
from typing import Optional

import httpx
from fastapi import Depends, Header, HTTPException, status

from app.core.config import Settings, get_settings


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    email: Optional[str] = None
    plan_tier: str = "free"


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def verify_supabase_hs256_token(token: str, jwt_secret: str) -> dict:
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("Formato JWT inválido")

    header_b64, payload_b64, sig_b64 = parts
    header = json.loads(_b64url_decode(header_b64))
    if header.get("alg") != "HS256":
        raise ValueError("Algoritmo JWT no es HS256")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(
        jwt_secret.encode("utf-8"),
        signing_input,
        hashlib.sha256,
    ).digest()
    actual_sig = _b64url_decode(sig_b64)

    if not hmac.compare_digest(expected_sig, actual_sig):
        raise ValueError("Firma JWT inválida")

    payload = json.loads(_b64url_decode(payload_b64))
    exp = payload.get("exp")
    if isinstance(exp, (int, float)) and time.time() > exp:
        raise ValueError("Token expirado")

    if not payload.get("sub"):
        raise ValueError("Token sin identificador de usuario (sub)")
    return payload


async def _verify_via_supabase_api(token: str, settings: Settings) -> AuthenticatedUser:
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No se pudo validar la sesión de usuario.",
        )

    url = f"{settings.supabase_url.rstrip('/')}/auth/v1/user"
    headers = {
        "Authorization": f"Bearer {token}",
        "apikey": settings.supabase_anon_key,
    }
    async with httpx.AsyncClient(timeout=5.0) as client:
        resp = await client.get(url, headers=headers)
    if resp.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión inválida o expirada.",
        )
    data = resp.json()
    return AuthenticatedUser(
        user_id=str(data["id"]),
        email=data.get("email"),
    )


async def get_current_user(
    authorization: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> AuthenticatedUser:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Falta token de autorización Bearer.",
        )

    token = authorization.split(" ", 1)[1].strip()
    if (
        settings.app_env == "development"
        and settings.allow_dev_auth
        and not settings.supabase_url
        and token.startswith("dev:")
        and len(token) > 4
    ):
        dev_uid = token.split(":", 1)[1].strip()
        return AuthenticatedUser(user_id=dev_uid, email=f"{dev_uid}@local.dev")

    if settings.supabase_jwt_secret:
        try:
            payload = verify_supabase_hs256_token(token, settings.supabase_jwt_secret)
            return AuthenticatedUser(
                user_id=str(payload["sub"]),
                email=payload.get("email"),
            )
        except ValueError as exc:
            # Si el token usa ES256/RS256 y hay URL de Supabase, validamos por API
            if "HS256" in str(exc) and settings.supabase_url:
                return await _verify_via_supabase_api(token, settings)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Token inválido: {exc}",
            ) from exc

    return await _verify_via_supabase_api(token, settings)
