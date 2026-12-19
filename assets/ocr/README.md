# Offline OCR data

23-PDF samples text from different parts of each scanned page. The editor selects from 11 local language models and can combine models on multilingual pages. The interface language is independent. See the [scan workflow and limitations](../../docs/USER_GUIDE.md#recognize-scans) and [OCR regression tests](../../CONTRIBUTING.md#focused-checks).

The engine can estimate the printed typeface using supported fonts already installed in Windows and the bundled Japanese fonts below. Model selection and font matching run on the device.

## Language models

The local engine reads bundled Tesseract fast language models from this directory.
The files come from [tesseract-ocr/tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd)
at revision `87416418657359cb625c412a48b6e1d6d41c29bd`, with the upstream Apache 2.0 license in `LICENSE`.

| File | Language | SHA-256 |
| --- | --- | --- |
| eng.traineddata | English | 7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2 |
| tur.traineddata | Turkish | 7393381111e1152420fc4092cb44eef4237580d21b92bf30d7d221aad192c6b7 |
| deu.traineddata | German | 19d219bbb6672c869d20a9636c6816a81eb9a71796cb93ebe0cb1530e2cdb22d |
| spa.traineddata | Spanish | 6f2e04d02774a18f01bed44b1111f2cd7f3ba7ac9dc4373cd3f898a40ea6b464 |
| fra.traineddata | French | ced037562e8c80c13122dece28dd477d399af80911a28791a66a63ac1e3445ca |
| jpn.traineddata | Japanese | 1f5de9236d2e85f5fdf4b3c500f2d4926f8d9449f28f5394472d9e8d83b91b4d |
| por.traineddata | Portuguese | c4932b937207a9514b7514d518b931a99938c02a28a5a5a553f8599ed58b7deb |
| rus.traineddata | Russian | e16e5e036cce1d9ec2b00063cf8b54472625b9e14d893a169e2b0dedeb4df225 |
| ita.traineddata | Italian | b8f89e1e785118dac4d51ae042c029a64edb5c3ee42ef73027a6d412748d8827 |
| nld.traineddata | Dutch | ced0e5e046a84c908a6aa7accbef9a232c4a5d9a8276691b81c6ee64d02963f6 |
| pol.traineddata | Polish | c4476cdbc0e33d898d32345122b7be1cbf85ace15f920f06c7714756e1ef79b2 |

## Japanese fonts

Japanese OCR uses BIZ UDGothic for editable text. The regular and bold TrueType files come from
[Google Fonts](https://github.com/google/fonts/tree/6ce172f74aa355ea43eb964fa4a91570a4d3064d/ofl/bizudgothic)
at revision `6ce172f74aa355ea43eb964fa4a91570a4d3064d`. The original copyright and SIL Open Font License 1.1 are in `OFL.txt`.

| File | SHA-256 |
| --- | --- |
| BIZUDGothic-Regular.ttf | 709fcd41e3209fb765da750472f55ccdf925653e9fa7e1eb007cb65c8f749c75 |
| BIZUDGothic-Bold.ttf | 98a528b6b638463041968783cc0f63adaf4cdc26f5398afed68bab712d1113f3 |
| OFL.txt | e753d7155d53c747d037a445e584c8ecfca6dd79846db610417e282a736b28bc |
