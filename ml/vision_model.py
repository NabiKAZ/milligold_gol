import torch
from torch import nn
from torchvision.models import MobileNet_V3_Small_Weights, mobilenet_v3_small

LABELS = ("left", "right")


class PlayerHandModel(nn.Module):
    def __init__(self, pretrained=False):
        super().__init__()
        weights = MobileNet_V3_Small_Weights.DEFAULT if pretrained else None
        self.encoder = mobilenet_v3_small(weights=weights).features
        for parameter in self.encoder.parameters():
            parameter.requires_grad = False

        self.pool = nn.AdaptiveAvgPool2d(1)
        self.head = nn.Sequential(
            nn.Linear(576 * 3, 256),
            nn.Hardswish(),
            nn.Dropout(0.35),
            nn.Linear(256, len(LABELS)),
        )
        self.register_buffer(
            "mean",
            torch.tensor((0.485, 0.456, 0.406)).view(1, 3, 1, 1),
        )
        self.register_buffer(
            "std",
            torch.tensor((0.229, 0.224, 0.225)).view(1, 3, 1, 1),
        )

    def forward(self, videos):
        batch, frames, channels, height, width = videos.shape
        images = videos.reshape(batch * frames, channels, height, width).float() / 255.0
        images = (images - self.mean) / self.std
        features = self.pool(self.encoder(images)).flatten(1)
        features = features.reshape(batch, frames, -1)
        temporal = torch.cat(
            (
                features.mean(dim=1),
                features.max(dim=1).values,
                features[:, -1] - features[:, 0],
            ),
            dim=1,
        )
        return self.head(temporal)
