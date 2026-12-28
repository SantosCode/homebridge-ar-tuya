'use strict';
/**
 * homebridge-ar-tuya — Ar-condicionado Gree (infravermelho Tuya) no HomeKit
 * como HeaterCooler: liga/desliga, modo (resfriar/aquecer/automático),
 * temperatura alvo e velocidade do ventilador.
 * Rotas IR provadas em 24–26/12/2026:
 *   cena:  POST /v2.0/infrareds/{gateway}/air-conditioners/{remote}/scenes/command
 *   status: GET /v2.0/infrareds/{gateway}/remotes/{remote}/ac/status
 *   desligar: chave padrão PowerOff (categoryId 5)
 * Modos Gree: 0 cool, 1 heat, 2 auto, 3 fan, 4 dry. Wind: 0 auto, 1 low, 2 mid, 3 high.
 * Credenciais vêm SÓ do config.json do Homebridge.
 */
const crypto = require('crypto');

let Service, Characteristic;

module.exports = (api) => {
  Service = api.hap.Service;
  Characteristic = api.hap.Characteristic;
  api.registerAccessory('homebridge-ar-tuya', 'ArTuya', ArAccessory);
};

class TuyaClient {
  constructor(accessId, accessSecret, endpoint) {
    this.id = accessId;
    this.secret = accessSecret;
    this.endpoint = (endpoint || 'https://openapi.tuyaus.com').replace(/\/$/, '');
    this.token = null;
    this.tokenExpire = 0;
  }
  _headers(method, path, params, bodyStr, token) {
    const t = String(Date.now());
    const bodyHash = crypto.createHash('sha256').update(bodyStr || '').digest('hex');
    let sts = `${method}\n${bodyHash}\n\n${path}`;
    if (params) sts += '?' + Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
    const sign = crypto.createHmac('sha256', this.secret)
      .update(this.id + (token || '') + t + sts).digest('hex').toUpperCase();
    return { client_id: this.id, sign, sign_method: 'HMAC-SHA256', access_token: token || '', t, lang: 'en', 'Content-Type': 'application/json' };
  }
  async _fetch(method, path, params, body, token) {
    const bodyStr = body ? JSON.stringify(body) : '';
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    const res = await fetch(this.endpoint + path + qs, {
      method,
      headers: this._headers(method, path, params, bodyStr, token),
      body: body ? Buffer.from(bodyStr) : undefined,
    });
    return res.json();
  }
  async _getToken(force) {
    if (!force && this.token && Date.now() < this.tokenExpire - 60000) return this.token;
    const out = await this._fetch('GET', '/v1.0/token', { grant_type: 1 }, null, '');
    if (!out.success) throw new Error(`Tuya token ${out.code}: ${out.msg}`);
    this.token = out.result.access_token;
    this.tokenExpire = Date.now() + (out.result.expire_time || 7200) * 1000;
    return this.token;
  }
  async request(method, path, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this._getToken(attempt > 0);
      const out = await this._fetch(method, path, null, body, token);
      if (out.code === 1010 && attempt === 0) continue;
      if (!out.success) throw new Error(`Tuya API ${out.code}: ${out.msg}`);
      return out.result;
    }
    throw new Error('Tuya API: token refresh failed');
  }
}

const MODE = { COOL: '0', HEAT: '1', AUTO: '2', FAN: '3', DRY: '4' };

class ArAccessory {
  constructor(log, config) {
    this.log = log;
    this.name = config.name || 'Ar-condicionado';
    this.gatewayId = config.gatewayId;
    this.remoteId = config.remoteId;
    this.client = new TuyaClient(config.accessId, config.accessSecret, config.endpoint);
    // Estado é o que a Tuya acredita (IR não confirma fisicamente).
    this.state = { on: false, mode: MODE.COOL, temp: 22, wind: '1', currentTemp: 22 };
    this._timer = null;
    this._lastCommandAt = 0;

    const C = Characteristic;
    this.service = new Service.HeaterCooler(this.name);
    this.service.getCharacteristic(C.Active)
      .onGet(() => (this.state.on ? 1 : 0))
      .onSet((v) => { this.state.on = !!v; this._queue(); });
    this.service.getCharacteristic(C.CurrentHeaterCoolerState)
      .onGet(() => {
        if (!this.state.on) return 0; // INACTIVE
        if (this.state.mode === MODE.HEAT) return 2; // HEATING
        return 3; // COOLING (cool/auto/fan/dry)
      });
    this.service.getCharacteristic(C.TargetHeaterCoolerState)
      .setProps({ validValues: [0, 1, 2] }) // AUTO, HEAT, COOL
      .onGet(() => (this.state.mode === MODE.AUTO ? 0 : this.state.mode === MODE.HEAT ? 1 : 2))
      .onSet((v) => {
        this.state.mode = v === 0 ? MODE.AUTO : v === 1 ? MODE.HEAT : MODE.COOL;
        this.state.on = true;
        this.service.updateCharacteristic(C.Active, 1);
        this._queue();
      });
    this.service.getCharacteristic(C.CurrentTemperature)
      .onGet(() => this.state.currentTemp);
    this.service.getCharacteristic(C.CoolingThresholdTemperature)
      .setProps({ minValue: 16, maxValue: 30, minStep: 1 })
      .onGet(() => this.state.temp)
      .onSet((v) => { this.state.temp = Math.round(v); this._queue(); });
    this.service.getCharacteristic(C.HeatingThresholdTemperature)
      .setProps({ minValue: 16, maxValue: 30, minStep: 1 })
      .onGet(() => this.state.temp)
      .onSet((v) => { this.state.temp = Math.round(v); this._queue(); });
    this.service.getCharacteristic(C.RotationSpeed)
      .setProps({ minValue: 0, maxValue: 100, minStep: 25 })
      .onGet(() => ({ '0': 0, '1': 25, '2': 50, '3': 100 })[this.state.wind] ?? 25)
      .onSet((v) => {
        this.state.wind = v === 0 ? '0' : v <= 25 ? '1' : v <= 50 ? '2' : '3';
        this._queue();
      });

    this.info = new Service.AccessoryInformation()
      .setCharacteristic(C.Manufacturer, 'Gree (via Tuya IR)')
      .setCharacteristic(C.Model, 'Ar-condicionado infravermelho')
      .setCharacteristic(C.SerialNumber, this.remoteId);

    this._poll();
    setInterval(() => this._poll(), (config.pollSeconds || 60) * 1000);
  }

  _queue() {
    this._lastCommandAt = Date.now();
    clearTimeout(this._timer);
    // 1,5s: o Casa manda liga/modo/temperatura/ventilador em sequência;
    // espera a rajada inteira p/ enviar uma cena só com os valores finais.
    this._timer = setTimeout(() => this._send().catch((e) => this.log.error(`Ar: ${e.message}`)), 1500);
  }

  async _send() {
    if (!this.state.on) {
      await this.client.request('POST',
        `/v2.0/infrareds/${this.gatewayId}/remotes/${this.remoteId}/command`,
        { categoryId: 5, key: 'PowerOff' });
      this.log.info('Ar: PowerOff enviado (IR, sem confirmação física)');
      return;
    }
    let scene;
    if (this.state.mode === MODE.AUTO) {
      scene = { power: '1', mode: MODE.AUTO, wind: '0' }; // auto exige vento automático e sem temp
    } else if (this.state.mode === MODE.DRY) {
      scene = { power: '1', mode: MODE.DRY, temp: String(this.state.temp), wind: '1' };
    } else {
      scene = { power: '1', mode: this.state.mode, temp: String(this.state.temp), wind: this.state.wind };
    }
    await this.client.request('POST',
      `/v2.0/infrareds/${this.gatewayId}/air-conditioners/${this.remoteId}/scenes/command`, scene);
    this.log.info(`Ar: cena enviada ${JSON.stringify(scene)} (IR, sem confirmação física)`);
  }

  async _poll() {
    // Não sobrescreve ajuste recente do usuário com o estado que a Tuya
    // acredita (IR não confirma; o status pode estar velho).
    if (Date.now() - this._lastCommandAt < 120000) return;
    try {
      const r = await this.client.request('GET',
        `/v2.0/infrareds/${this.gatewayId}/remotes/${this.remoteId}/ac/status`);
      if (!r) return;
      const C = Characteristic;
      if (r.power !== undefined) {
        this.state.on = String(r.power) === '1' || r.power === true;
        this.service.updateCharacteristic(C.Active, this.state.on ? 1 : 0);
      }
      if (r.mode !== undefined) this.state.mode = String(r.mode);
      if (r.temp !== undefined) {
        this.state.temp = Number(r.temp);
        this.service.updateCharacteristic(C.CoolingThresholdTemperature, this.state.temp);
        this.service.updateCharacteristic(C.HeatingThresholdTemperature, this.state.temp);
      }
      if (r.wind !== undefined) this.state.wind = String(r.wind);
    } catch (e) {
      this.log.warn(`Ar poll: ${e.message}`);
    }
  }

  getServices() { return [this.info, this.service]; }
}
