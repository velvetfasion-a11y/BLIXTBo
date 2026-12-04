import base64

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "sqlite:////data/blixtbo.db"
    app_secret: str = "dev-only-change-me"
    worker_kek: str = ""
    # Public half seals passwords before they touch the queue. Not a secret.
    worker_seal_public: str = ""
    # Private half. Only the worker may set this. The API leaves it empty.
    worker_seal_private: str = ""
    owner_google_email: str = ""
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = ""
    public_url: str = "http://127.0.0.1:8080"
    admin_path: str = "/internal/ops"
    hf_model: str = "intfloat/multilingual-e5-small"
    hf_token: str = ""
    match_backend: str = "hf-inference"
    landlord_mode: str = "dry-run"
    data_backend: str = "postgres"
    firebase_project_id: str = ""
    firebase_service_account: str = ""
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_price_id: str = ""
    premium_price_kr: float = 99
    trial_days: int = 0
    free_auto_apply_limit: int = 5
    public_app_url: str = "http://127.0.0.1:43123"
    # Optional. After a review of 4 or 5 the app links here. Empty hides the button.
    google_review_url: str = ""
    # Support mail is optional. Empty SMTP_HOST stores the ticket and sends nothing.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    smtp_tls: bool = True
    support_email: str = "support@blixtbo.se"
    # Escalation mail. Empty uses support_email.
    owner_alert_email: str = ""
    # Optional assistant. Empty key: the app shows the ticket form and calls no model.
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    support_ticket_limit: int = 5
    support_chat_limit: int = 20
    # GB-56: geocode listings that arrive without coordinates (OpenStreetMap Nominatim, 1 request/second, cached).
    geocode_enabled: bool = True
    # Switch for the public HomeQ search that feeds the listing snapshot. Their terms need a written agreement
    # for automated reads; set HOMEQ_PUBLIC_LISTINGS=0 to stop reading it.
    homeq_public_listings: bool = True
    # GB-64: the HomeQ floor/date lookups run in the worker. Set DETAILS_IN_API=1 only to run them in the API again.
    details_in_api: bool = False

    def kek_bytes(self) -> bytes:
        if not self.worker_kek:
            raise RuntimeError("WORKER_KEK is not set. This process cannot read landlord logins.")
        raw = base64.b64decode(self.worker_kek)
        if len(raw) != 32:
            raise RuntimeError("WORKER_KEK must be 32 bytes, base64-encoded.")
        return raw


def load_settings() -> Settings:
    return Settings()


settings = load_settings()
