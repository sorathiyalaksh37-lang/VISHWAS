"""
Privacy Service for Phase 9: PII Protection and Data Sanitization

This service provides centralized PII protection across the application:
- Masks PII in transcripts, agent findings, and reasons BEFORE SQLite persistence
- Stores non-sensitive PII masking audit records (type, token, counts) in SQLite
- Sanitizes API responses at the presentation layer as defense-in-depth
- Redacts sensitive data from logs
"""
import logging
from typing import List, Dict, Optional, Any, Tuple
from sqlalchemy.orm import Session
from app.extractors.pii_masker import get_pii_masker, PII_PATTERNS

logger = logging.getLogger(__name__)


class PrivacyService:
    """
    Centralized privacy and PII protection service.
    
    Design principles:
    - Raw data stored in database for analysis and audit
    - Sanitized data returned in API responses by default
    - Masking preserves fraud detection context (keeps [MASKED_X] tokens)
    - Separate access policies for raw vs sanitized data
    """
    
    def __init__(self):
        """Initialize privacy service with PII masker."""
        self.pii_masker = get_pii_masker()
        logger.info("PrivacyService initialized")
    
    def sanitize_transcript_segments(
        self,
        segments: List[Dict[str, Any]],
        audit: bool = True
    ) -> List[Dict[str, Any]]:
        """
        Sanitize transcript segments for API response.
        
        Masks PII in the 'text' field of each segment while preserving structure.
        
        Args:
            segments: List of transcript segment dictionaries
            audit: Whether to log masking statistics
            
        Returns:
            List of sanitized segments with masked PII
        """
        if not segments:
            return segments
        
        sanitized = []
        total_stats: Dict[str, int] = {}
        
        for segment in segments:
            # Create a copy to avoid modifying original
            sanitized_segment = segment.copy()
            
            # Mask PII in text field
            raw_text = segment.get("text")
            if raw_text:
                masked_text, stats = self.pii_masker.mask_text(raw_text, audit=False)
                sanitized_segment["text"] = masked_text
                if segment.get("words") and isinstance(segment["words"], list):
                    sanitized_segment["words"] = self._mask_segment_words(
                        segment["words"], raw_text
                    )
                
                # Aggregate stats
                for pii_type, count in stats.items():
                    total_stats[pii_type] = total_stats.get(pii_type, 0) + count
            elif segment.get("words") and isinstance(segment["words"], list):
                sanitized_segment["words"] = self._mask_segment_words(segment["words"], "")
            
            sanitized.append(sanitized_segment)
        
        if audit and total_stats:
            logger.info(
                f"Sanitized {len(segments)} transcript segments, "
                f"masked {sum(total_stats.values())} PII instances: "
                f"{', '.join(f'{k}={v}' for k, v in total_stats.items())}"
            )
        
        return sanitized
    
    def sanitize_transcript_response(
        self,
        transcript_dict: Optional[Dict[str, Any]]
    ) -> Optional[Dict[str, Any]]:
        """
        Sanitize complete transcript response.
        
        Args:
            transcript_dict: Transcript dictionary from database
            
        Returns:
            Sanitized transcript dictionary safe for API response
        """
        if not transcript_dict:
            return None
        
        # Create a copy
        sanitized = transcript_dict.copy()
        
        # Sanitize segments
        if "segments" in sanitized and sanitized["segments"]:
            sanitized["segments"] = self.sanitize_transcript_segments(
                sanitized["segments"],
                audit=True
            )
        
        return sanitized
    
    def sanitize_agent_findings(
        self,
        findings: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        """
        Sanitize agent findings for API response.
        
        Masks PII in evidence_text fields.
        
        Args:
            findings: List of agent finding dictionaries
            
        Returns:
            List of sanitized findings
        """
        if not findings:
            return findings
        
        sanitized = []
        
        for finding in findings:
            sanitized_finding = finding.copy()
            
            # Mask PII in evidence text
            if "evidence_text" in finding and finding["evidence_text"]:
                masked_text, _ = self.pii_masker.mask_text(finding["evidence_text"], audit=False)
                sanitized_finding["evidence_text"] = masked_text
            
            sanitized.append(sanitized_finding)
        
        return sanitized
    
    def sanitize_analysis_report(
        self,
        report_dict: Dict[str, Any]
    ) -> Dict[str, Any]:
        """
        Sanitize complete analysis report for API response.
        
        Applies PII masking to:
        - Transcript segments
        - Agent findings evidence text
        - Reasons (if they contain quotes)
        
        Args:
            report_dict: Report dictionary ready for serialization
            
        Returns:
            Sanitized report dictionary safe for API response
        """
        # Create a copy
        sanitized = report_dict.copy()
        
        # Sanitize transcript
        if "transcript" in sanitized and sanitized["transcript"]:
            transcript_data = sanitized["transcript"]
            if isinstance(transcript_data, dict) and "segments" in transcript_data:
                transcript_data["segments"] = self.sanitize_transcript_segments(
                    transcript_data["segments"],
                    audit=False
                )
        
        # Sanitize agent findings
        if "agent_findings" in sanitized and sanitized["agent_findings"]:
            sanitized["agent_findings"] = self.sanitize_agent_findings(
                sanitized["agent_findings"]
            )
        
        # Sanitize reasons (may contain quoted text with PII)
        if "reasons" in sanitized and sanitized["reasons"]:
            sanitized_reasons = []
            for reason in sanitized["reasons"]:
                if isinstance(reason, str):
                    masked_reason, _ = self.pii_masker.mask_text(reason, audit=False)
                    sanitized_reasons.append(masked_reason)
                else:
                    sanitized_reasons.append(reason)
            sanitized["reasons"] = sanitized_reasons
        
        logger.debug(f"Sanitized analysis report for call_id={sanitized.get('call_id')}")
        return sanitized
    
    def redact_for_logging(self, text: str, max_length: int = 100) -> str:
        """
        Redact sensitive data for safe logging.
        
        Masks PII and truncates to reasonable length for log entries.
        
        Args:
            text: Text to redact
            max_length: Maximum length for log output
            
        Returns:
            Redacted and truncated text safe for logging
        """
        if not text:
            return text
        
        # Mask PII
        masked, _ = self.pii_masker.mask_text(text, audit=False)
        
        # Truncate if needed
        if len(masked) > max_length:
            masked = masked[:max_length] + "..."
        
        return masked
    
    def is_sensitive_filename(self, filename: str) -> bool:
        """
        Check if filename might contain PII.
        
        Returns True if filename should be sanitized before logging.
        """
        if not filename:
            return False
        
        return self.pii_masker.is_sensitive(filename)
    
    def sanitize_error_message(self, error_msg: str) -> str:
        """
        Sanitize error messages before returning to client.
        
        Masks PII that might appear in error messages (e.g., from validation).
        
        Args:
            error_msg: Original error message
            
        Returns:
            Sanitized error message safe for client response
        """
        if not error_msg:
            return error_msg
        
        masked, _ = self.pii_masker.mask_text(error_msg, audit=False)
        return masked

    def _mask_segment_words(
        self,
        words: List[Dict[str, Any]],
        segment_text: str,
    ) -> List[Dict[str, Any]]:
        """Mask PII inside word-level ASR timestamps without storing raw matches."""
        ephemeral_spans: List[Tuple[str, str]] = []
        if segment_text:
            for pii_type, (pattern, replacement) in self.pii_masker.compiled_patterns.items():
                for match in pattern.finditer(segment_text):
                    matched_val = match.group(0).strip().lower()
                    if matched_val:
                        ephemeral_spans.append((matched_val, replacement))

        sanitized_words: List[Dict[str, Any]] = []
        for entry in words:
            if not isinstance(entry, dict):
                sanitized_words.append(entry)
                continue
            item = entry.copy()
            raw_word = str(item.get("word") or "")
            masked_word, _ = self.pii_masker.mask_text(raw_word, audit=False)
            stripped = masked_word.strip().lower()
            if stripped and not stripped.startswith("[masked_") and ephemeral_spans:
                # Catch multi-word PII sequences split across Whisper word tokens (e.g. split card/phone digits)
                alnum_len = sum(ch.isalnum() for ch in stripped)
                if alnum_len >= 3 and any(ch.isdigit() or "@" in stripped for ch in stripped):
                    for matched_val, replacement in ephemeral_spans:
                        if stripped in matched_val:
                            leading_ws = raw_word[: len(raw_word) - len(raw_word.lstrip())]
                            item["word"] = f"{leading_ws}{replacement}"
                            break
                    else:
                        item["word"] = masked_word
                else:
                    item["word"] = masked_word
            else:
                item["word"] = masked_word
            sanitized_words.append(item)
        return sanitized_words

    def mask_and_record_for_storage(
        self,
        db: Optional[Session],
        call_id: str,
        transcript_dict: Optional[Dict[str, Any]] = None,
        agent_findings: Optional[List[Dict[str, Any]]] = None,
        reasons: Optional[List[str]] = None,
    ) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], List[str], List[Dict[str, Any]]]:
        """
        Mask PII in transcript, agent findings, and reasons BEFORE storing in SQLite,
        and persist non-sensitive PIIMaskingRecord audit rows to SQLite.

        Returns:
            (masked_transcript_dict, masked_findings, masked_reasons, audit_entries)
        """
        audit_entries: List[Dict[str, Any]] = []

        # 1. Mask transcript segments & words
        masked_transcript: Optional[Dict[str, Any]] = None
        if transcript_dict is not None:
            masked_transcript = transcript_dict.copy()
            raw_segments = masked_transcript.get("segments") or []
            masked_segments: List[Dict[str, Any]] = []
            for idx, segment in enumerate(raw_segments):
                seg_copy = segment.copy()
                raw_text = seg_copy.get("text") or ""
                if raw_text:
                    masked_text, stats = self.pii_masker.mask_text(raw_text, audit=False)
                    seg_copy["text"] = masked_text
                    if seg_copy.get("words") and isinstance(seg_copy["words"], list):
                        seg_copy["words"] = self._mask_segment_words(seg_copy["words"], raw_text)
                    for pii_type, count in stats.items():
                        audit_entries.append({
                            "pii_type": pii_type,
                            "masked_token": PII_PATTERNS[pii_type][1],
                            "occurrence_count": count,
                            "source_field": "transcript",
                            "segment_index": idx,
                        })
                masked_segments.append(seg_copy)
            masked_transcript["segments"] = masked_segments

        # 2. Mask agent findings evidence text
        masked_findings: List[Dict[str, Any]] = []
        for idx, finding in enumerate(agent_findings or []):
            finding_copy = finding.copy()
            evidence_text = finding_copy.get("evidence_text") or ""
            if evidence_text:
                masked_text, stats = self.pii_masker.mask_text(evidence_text, audit=False)
                finding_copy["evidence_text"] = masked_text
                for pii_type, count in stats.items():
                    audit_entries.append({
                        "pii_type": pii_type,
                        "masked_token": PII_PATTERNS[pii_type][1],
                        "occurrence_count": count,
                        "source_field": "agent_findings",
                        "segment_index": idx,
                    })
            masked_findings.append(finding_copy)

        # 3. Mask reasons
        masked_reasons: List[str] = []
        for idx, reason in enumerate(reasons or []):
            if isinstance(reason, str) and reason:
                masked_reason, stats = self.pii_masker.mask_text(reason, audit=False)
                masked_reasons.append(masked_reason)
                for pii_type, count in stats.items():
                    audit_entries.append({
                        "pii_type": pii_type,
                        "masked_token": PII_PATTERNS[pii_type][1],
                        "occurrence_count": count,
                        "source_field": "reasons",
                        "segment_index": idx,
                    })
            else:
                masked_reasons.append(reason)

        # 4. Persist PII masking audit metadata into SQLite (no raw PII stored)
        if db is not None and call_id:
            from app.models.call import PIIMaskingRecord

            existing_records = (
                db.query(PIIMaskingRecord)
                .filter(PIIMaskingRecord.call_id == call_id)
                .all()
            )
            for rec in existing_records:
                db.delete(rec)
            if existing_records:
                db.flush()

            for entry in audit_entries:
                db.add(
                    PIIMaskingRecord(
                        call_id=call_id,
                        pii_type=entry["pii_type"],
                        masked_token=entry["masked_token"],
                        occurrence_count=entry["occurrence_count"],
                        source_field=entry["source_field"],
                        segment_index=entry["segment_index"],
                    )
                )

        if audit_entries:
            total_masked = sum(e["occurrence_count"] for e in audit_entries)
            logger.info(
                "[%s] Stored masked transcript/findings and recorded %d PII mask audit rows (%d occurrences)",
                call_id,
                len(audit_entries),
                total_masked,
            )

        return masked_transcript, masked_findings, masked_reasons, audit_entries


# Singleton instance
_privacy_service_instance = None


def get_privacy_service() -> PrivacyService:
    """Get or create the global PrivacyService singleton."""
    global _privacy_service_instance
    if _privacy_service_instance is None:
        _privacy_service_instance = PrivacyService()
    return _privacy_service_instance


def sanitize_for_api(data: Dict[str, Any]) -> Dict[str, Any]:
    """
    Convenience function to sanitize data for API response.
    
    Automatically detects and sanitizes analysis reports.
    """
    service = get_privacy_service()
    
    # Check if this is an analysis report
    if "transcript" in data or "agent_findings" in data:
        return service.sanitize_analysis_report(data)
    
    return data


def redact_for_log(text: str) -> str:
    """Convenience function to redact text for logging."""
    service = get_privacy_service()
    return service.redact_for_logging(text)
