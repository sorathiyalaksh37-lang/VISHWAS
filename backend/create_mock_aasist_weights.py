"""
Create a mock AASIST model for testing integration.

This creates a minimal PyTorch model that matches the AASIST architecture
so we can test the full pipeline without needing the actual trained weights.

For production, replace with actual AASIST-L.pth from official repository.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

def create_mock_model():
    """Create mock AASIST model for testing."""
    try:
        import torch
        import torch.nn as nn
        from app.audio.aasist_model import AASISTModel
        
        print("Creating mock AASIST model...")
        
        # Create model instance
        model = AASISTModel(in_dim=80, hidden_dim=256)
        
        # Initialize with random weights (for testing only)
        for param in model.parameters():
            if param.dim() > 1:
                nn.init.xavier_uniform_(param)
        
        # Save as .pth file
        output_dir = Path("pretrained_models")
        output_dir.mkdir(exist_ok=True)
        
        output_path = output_dir / "AASIST-L-MOCK.pth"
        
        # Save model state dict
        torch.save({
            'model': model.state_dict(),
            'note': 'This is a MOCK model for testing. Replace with actual AASIST-L.pth for production.',
        }, output_path)
        
        print(f"✓ Mock model saved to: {output_path}")
        print(f"  File size: {output_path.stat().st_size / 1024:.1f} KB")
        print()
        print("⚠️  WARNING: This is a MOCK model with random weights.")
        print("   It will produce random predictions and is ONLY for testing.")
        print("   For production, download actual AASIST-L.pth from:")
        print("   https://github.com/clovaai/aasist")
        
        return True
        
    except Exception as e:
        print(f"✗ Failed to create mock model: {e}")
        import traceback
        traceback.print_exc()
        return False


if __name__ == "__main__":
    success = create_mock_model()
    sys.exit(0 if success else 1)
