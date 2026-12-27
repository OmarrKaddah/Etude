# Third-party work in this repository

| What | Where | Licence |
|---|---|---|
| Salamander Grand Piano V3 by Alexander Holm (samples, re-encoded as MP3) | `web/sounds/piano` | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) |
| FluidR3 GM soundfont by Frank Wen (harpsichord samples) | `web/sounds/harpsichord` | MIT |
| OpenSheetMusicDisplay | `web/vendor` | BSD-3-Clause |
| three.js | `web/vendor` | MIT |
| Basic Pitch by Spotify (model and JavaScript port) | `web/vendor`, `companion/models/nmp.onnx` | Apache-2.0 |
| Fraunces, Inter | `web/vendor/fonts` | SIL Open Font License 1.1 |
| Eleven classical scores, from the [MuseTrainer library](https://github.com/musetrainer/library), published there as public domain | `web/library` | Public domain |
| *Lamma Bada Yatathanna*, traditional, melody read from a [public-domain engraving](https://commons.wikimedia.org/wiki/File:Lamma_bada_yatathanna.jpg) | `web/js/library.js` | Public domain |
| *El Helwa Di*, Sayed Darwish (1892–1923), melody only | `web/js/library.js` | Public domain |

The listening network in `web/models/ear.json` was trained for this project by the code in
`research/ear`, on audio rendered from the MusyngKite and FatBoy soundfonts (CC BY-SA 3.0; neither is
included). The Salamander and FluidR3 pianos were kept out of training to test it.

# Installed on your computer by the start script, not included here

| What | Licence of the code | Note |
|---|---|---|
| Demucs (`demucs-infer`) | MIT | The pretrained weights were trained on MUSDB18-HQ and extra songs; check their terms before commercial use |
| Transkun | MIT | Pretrained weights ship in the package |
| torchcrepe | MIT | |
| Beat This! | MIT | |
| Ollama and its language models | MIT, and each model's own licence | You choose the model |
