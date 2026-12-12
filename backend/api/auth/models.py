"""
认证模块 Pydantic 请求模型。
"""

from typing import Optional

from pydantic import BaseModel, Field

from .constants import MAX_AVATAR_INDEX


class RegisterRequest(BaseModel):
    turnstile_token: str = Field(default="", max_length=2048)
    username: Optional[str] = Field(default=None, max_length=40)
    display_name: Optional[str] = Field(default=None, max_length=40)
    password: str = Field(..., min_length=6, max_length=64)
    avatar_index: int = Field(default=0, ge=0, le=MAX_AVATAR_INDEX)
    email: str = Field(..., min_length=5, max_length=120)
    email_code: str = Field(..., min_length=6, max_length=6)


class LoginRequest(BaseModel):
    turnstile_token: str = Field(default="", max_length=2048)
    username: Optional[str] = Field(default=None, max_length=120)
    email: Optional[str] = Field(default=None, max_length=120)
    password: str = Field(..., min_length=1, max_length=128)
    guest_device_id: Optional[str] = Field(default=None, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=64)


class ChangeAvatarRequest(BaseModel):
    new_avatar_index: int = Field(..., ge=0, le=MAX_AVATAR_INDEX)


class ChangeDisplayNameRequest(BaseModel):
    display_name: str = Field(..., min_length=1, max_length=40)


class BindEmailRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)
    code: str = Field(..., min_length=6, max_length=6)
    current_password: str = Field(..., min_length=1, max_length=128)


class UpdatePreferencesRequest(BaseModel):
    default_basemap: Optional[str] = Field(default=None, max_length=80)
    language: Optional[str] = Field(default=None, max_length=16)
    unit_system: Optional[str] = Field(default=None, max_length=16)
    preferred_agent_model: Optional[str] = Field(default=None, max_length=160)


class SendCodeRequest(BaseModel):
    """发送邮箱验证码请求"""
    turnstile_token: str = Field(default="", max_length=2048)
    email: str = Field(..., min_length=5, max_length=120)
    purpose: str = Field(..., min_length=1, max_length=32)
    username: Optional[str] = Field(default=None, max_length=40)


class VerifyCodeRequest(BaseModel):
    """校验邮箱验证码请求"""
    email: str = Field(..., min_length=5, max_length=120)
    code: str = Field(..., min_length=6, max_length=6)
    purpose: str = Field(..., min_length=1, max_length=32)


class ResetPasswordRequest(BaseModel):
    """通过邮箱验证码重置密码请求"""
    email: str = Field(..., min_length=5, max_length=120)
    code: str = Field(..., min_length=6, max_length=6)
    new_password: str = Field(..., min_length=6, max_length=64)
