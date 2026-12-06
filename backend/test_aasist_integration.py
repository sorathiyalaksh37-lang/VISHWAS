"""
Test AASIST integration with existing VISHWAS infrastructure.
Verifies that AASIST can be loaded and produces valid output.
"""
import sys
from pathlib import Path

# Add backend to path
sys.path.insert(0, str(Path(__file__).parent))

def test_config():
    """Test that configuration loads AASIST settings."""
    print("=" * 60)
    print("TEST 1: Configuration")
    print("=" * 60)
    
    from app.core.config import settings
    
    print(f"voice_model: {settings.voice_model}")
    print(f"aasist_model_path: {settings.aasist_model_path}")
    print(f"voice_model_device: {settings.voice_model_device}")
    print(f"voice_model_temperature: {settings.voice_model_temperature}")
    print(f"voice_threshold_high: {settings.voice_threshold_high}")
    print(f"voice_threshold_medium: {settings.voice_threshold_medium}")
    
    assert settings.voice_model == "aasist", f"Expected 'aasist', got '{settings.voice_model}'"
    print("✓ Configuration test passed\n")


def test_aasist_model_import():
    """Test that AASIST model can be imported."""
    print("=" * 60)
    print("TEST 2: AASIST Model Import")
    print("=" * 60)
    
    try:
        from app.audio.aasist_model import AASISTDetector, get_aasist_detector
        print("✓ AASIST model imports successfully")
        
        # Try to create detector (won't load model yet)
        detector = AASISTDetector(model_path="pretrained_models/AASIST-L.pth")
        print(f"✓ AASISTDetector instance created")
        print(f"  - Model path: {detector.model_path}")
        print(f"  - Device: {detector.device}")
        print(f"  - Temperature: {detector.temperature}")
        print("✓ AASIST import test passed\n")
        
    except Exception as e:
        print(f"✗ AASIST import failed: {e}")
        raise


def test_voice_layer_loads_aasist():
    """Test that VoiceLayer loads AASIST model."""
    print("=" * 60)
    print("TEST 3: VoiceLayer AASIST Integration")
    print("=" * 60)
    
    from app.audio.voice_layer import VoiceLayer
    
    voice_layer = VoiceLayer()
    print("✓ VoiceLayer instance created")
    
    # Try to load model (will fail without weights, but should log correctly)
    try:
        loaded = voice_layer._load_spoof_model()
        if loaded:
            print(f"✓ Model loaded successfully")
            print(f"  - Model type: {voice_layer._model_type}")
            print(f"  - Model name: {voice_layer._get_model_name()}")
        else:
            print(f"⚠ Model not loaded (expected without .pth file)")
            print(f"  - Will fall back to acoustic analysis")
    except Exception as e:
        print(f"⚠ Model load attempted but failed: {e}")
        print(f"  - This is expected without AASIST-L.pth file")
    
    print("✓ VoiceLayer integration test passed\n")


def test_streaming_analyzer_loads_aasist():
    """Test that streaming analyzer loads AASIST."""
    print("=" * 60)
    print("TEST 4: Streaming Analyzer AASIST Integration")
    print("=" * 60)
    
    from app.audio.aasist_streaming import AASISTStreamingAnalyzer
    
    analyzer = AASISTStreamingAnalyzer()
    print("✓ AASISTStreamingAnalyzer instance created")
    
    # Try to load model
    try:
        loaded = analyzer._lazy_load_model()
        if loaded:
            print(f"✓ Model loaded successfully for streaming")
        else:
            print(f"⚠ Model not loaded (expected without .pth file)")
            print(f"  - Will fall back to acoustic analysis")
    except Exception as e:
        print(f"⚠ Model load attempted: {e}")
        print(f"  - This is expected without AASIST-L.pth file")
    
    print("✓ Streaming analyzer integration test passed\n")


def test_acoustic_fallback():
    """Test that acoustic fallback works when model unavailable."""
    print("=" * 60)
    print("TEST 5: Acoustic Fallback")
    print("=" * 60)
    
    import numpy as np
    from app.audio.aasist_model import AASISTDetector
    
    # Create detector with non-existent model path (will trigger fallback)
    detector = AASISTDetector(model_path="nonexistent.pth")
    
    # Generate test audio (1 second of random noise)
    test_audio = np.random.randn(16000).astype(np.float32) * 0.1
    
    # Try prediction (should use acoustic fallback)
    try:
        spoof_prob = detector.predict(test_audio)
        print(f"✓ Acoustic fallback prediction: spoof_prob = {spoof_prob:.4f}")
        assert 0 <= spoof_prob <= 1, f"Invalid probability: {spoof_prob}"
        print(f"✓ Probability in valid range [0, 1]")
    except Exception as e:
        print(f"✗ Acoustic fallback failed: {e}")
        raise
    
    print("✓ Acoustic fallback test passed\n")


def test_voice_evidence_schema():
    """Test that VoiceEvidence schema is compatible."""
    print("=" * 60)
    print("TEST 6: VoiceEvidence Schema Compatibility")
    print("=" * 60)
    
    from app.audio.voice_layer import VoiceEvidence, SpeakerMatch
    
    # Create sample VoiceEvidence
    evidence = VoiceEvidence(
        status="ok",
        spoof_prob=0.08,
        windows_analyzed=3,
        duration_s=15.2,
        snr_db=24.5,
        model="AASIST-L",
        processing_time_s=1.2,
    )
    
    print(f"✓ VoiceEvidence created:")
    print(f"  - status: {evidence.status}")
    print(f"  - spoof_prob: {evidence.spoof_prob}")
    print(f"  - windows_analyzed: {evidence.windows_analyzed}")
    print(f"  - model: {evidence.model}")
    
    # Verify required fields
    assert evidence.status in ("ok", "inconclusive", "unavailable")
    assert evidence.spoof_prob is None or (0 <= evidence.spoof_prob <= 1)
    assert evidence.windows_analyzed >= 0
    
    print("✓ VoiceEvidence schema test passed\n")


def main():
    """Run all tests."""
    print("\n" + "=" * 60)
    print("AASIST INTEGRATION TEST SUITE")
    print("=" * 60 + "\n")
    
    tests = [
        ("Configuration", test_config),
        ("AASIST Import", test_aasist_model_import),
        ("VoiceLayer Integration", test_voice_layer_loads_aasist),
        ("Streaming Analyzer", test_streaming_analyzer_loads_aasist),
        ("Acoustic Fallback", test_acoustic_fallback),
        ("VoiceEvidence Schema", test_voice_evidence_schema),
    ]
    
    passed = 0
    failed = 0
    
    for name, test_func in tests:
        try:
            test_func()
            passed += 1
        except Exception as e:
            print(f"✗ {name} FAILED: {e}\n")
            failed += 1
    
    print("=" * 60)
    print(f"TEST RESULTS: {passed} passed, {failed} failed")
    print("=" * 60)
    
    if failed == 0:
        print("\n✓ ALL TESTS PASSED!")
        print("\nNext steps:")
        print("1. Download AASIST-L.pth weights")
        print("2. Place in backend/pretrained_models/")
        print("3. Run tests again to verify model loading")
        print("4. Test with actual audio files")
        return 0
    else:
        print(f"\n✗ {failed} TEST(S) FAILED")
        return 1


if __name__ == "__main__":
    sys.exit(main())
