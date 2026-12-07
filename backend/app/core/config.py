"""
Configuration management for VISHWAS backend.
Loads settings from environment variables.
"""
from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import List, Optional


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""
    
    # Application
    app_name: str = "vishwas-api"
    app_version: str = "0.1.0"
    debug: bool = True
    
    # Server
    host: str = "0.0.0.0"
    port: int = 8000
    
    # Database
    database_url: str = "sqlite:///./vishwas.db"
    
    # Authentication (Phase 7)
    secret_key: Optional[str] = "vishwas-dev-secret-key-32-chars-long-123456"
    
    # Storage
    upload_dir: str = "./storage/uploads"
    max_upload_size_mb: int = 50
    
    # Allowed file extensions (audio + video tracks)
    allowed_extensions: str = "wav,mp3,m4a,webm,ogg,flac,mp4,mov,mkv,avi"
    
    # CORS
    cors_origins: str = "http://localhost:8501,http://localhost:3000,http://localhost:5173"
    
    # Analysis
    analysis_mode: str = "mock"           # "real" | "mock"
    mock_processing_delay_seconds: int = 2

    # ASR — faster-whisper
    whisper_model_size: str = "base"      # base | small | medium
    whisper_device: str = "cpu"           # cpu | cuda
    whisper_compute_type: str = "int8"    # int8 | float16

    # Voice layer
    enable_voice_layer: bool = True
    voice_min_duration_s: float = 3.0
    voice_min_snr_db: float = 5.0
    
    # Voice anti-spoof model selection (Phase 2)
    voice_model: str = "aasist"           # "aasist" | "rawnet2" | "wav2vec2"
    aasist_model_path: str = "pretrained_models/AASIST-L.pth"
    rawnet2_model_path: str = "pretrained_models/RawNet2.pth"
    voice_model_device: str = "cpu"       # "cpu" | "cuda"
    voice_model_temperature: float = 1.0  # Un-dampened official AASIST-L logit scaling
    
    # Voice scoring thresholds
    voice_threshold_high: float = 0.80    # High confidence synthetic (10 points)
    voice_threshold_medium: float = 0.60  # Medium confidence (5 points)

    # Tier 2 — Agentic AI (Phase 3)
    tier2_enabled: bool = False
    tier2_provider: str = "openai"      # openai | anthropic | local
    tier2_model: str = "gpt-4o-mini"
    tier2_api_key: Optional[str] = None
    tier2_timeout: float = 30.0
    tier2_max_retries: int = 2
    tier2_max_input_tokens: int = 4000
    tier2_max_output_tokens: int = 2000

    # Parameter extraction LLM (Phase — Qwen2.5-3B-Instruct)
    llm_extraction_enabled: bool = False          # Set True to enable local Qwen
    llm_model_id: str = "Qwen/Qwen2.5-3B-Instruct"
    llm_model_revision: str = "main"
    llm_extraction_timeout: float = 60.0         # Per-call timeout in seconds

    # Logging
    log_level: str = "INFO"
    
    model_config = SettingsConfigDict(
        env_file=".env",
        case_sensitive=False,
        extra="ignore"
    )
    
    @property
    def allowed_extensions_list(self) -> List[str]:
        """Parse allowed extensions into a list."""
        return [ext.strip().lower() for ext in self.allowed_extensions.split(",")]
    
    @property
    def cors_origins_list(self) -> List[str]:
        """Parse CORS origins into a list."""
        return [origin.strip() for origin in self.cors_origins.split(",")]
    
    @property
    def max_upload_size_bytes(self) -> int:
        """Convert max upload size from MB to bytes."""
        return self.max_upload_size_mb * 1024 * 1024


settings = Settings()
