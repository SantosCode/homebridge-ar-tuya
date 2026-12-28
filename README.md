# homebridge-ar-tuya

Expõe o **ar-condicionado Gree** (controle infravermelho via blaster Tuya) no
app Casa como **HeaterCooler**: liga/desliga, modo resfriar/aquecer/automático,
temperatura alvo (16–30 °C) e velocidade do ventilador.

Plugin de **acessório**: entra na ponte principal já pareada, sem parear nada novo.

Rotas IR provadas em 24–26/12/2026 (cena completa; auto exige vento automático
e sem temperatura; desligar pela chave padrão `PowerOff`). IR não confirma
fisicamente: o estado mostrado é o que a Tuya acredita.

## Instalação no Pi

```bash
cd /var/lib/homebridge
git clone https://github.com/SantosCode/homebridge-ar-tuya.git
npm install ./homebridge-ar-tuya
```

## Configuração (UI → Plugins → Configurar)

- Nome: `Ar-condicionado`
- Tuya Access ID / Secret: par do projeto "Muse" (digitar direto na UI)
- Gateway (blaster): `84015433ecfabcb27cbb`
- Remote (ar): `ebeed33c3487588bf6ascc`
- Endpoint: `https://openapi.tuyaus.com`

Reiniciar o Homebridge; o ar aparece no Casa. Testar fisicamente.
