"use strict";

const { sealedBackupCodec } = require("./SealedBackupCodec");

const codec = sealedBackupCodec({ magic: "AgentOS Project Tunings\0v1\0", context: "agent-os:project-tunings:aes-256-gcm:v1",
    suffix: ".agent-os-project-settings.aosenc", maxPlaintext: 4096, codePrefix: "OS_PROJECT_SETTINGS",
    failureMessage: "Could not authenticate this encrypted project tuning backup. Check the file and key. Nothing was restored.",
    platformMessage: "Encrypted project tuning backup is currently supported only in the local Linux operator preview." });

const { fileName, openSealed, privateDirectory, readKey: readTuningKey, seal, sha256 } = codec;
module.exports = { fileName, openSealed, privateDirectory, readTuningKey, seal, sha256 };
