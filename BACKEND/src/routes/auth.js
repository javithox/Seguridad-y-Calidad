const express = require("express");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs")
const { pool } = require("../db");
const validate = require("../middleware/validate");
const { loginSchema, registerSchema } = require("../validations/auth");
const { normalizeRut } = require("../utils/rut");
const router = express.Router();
const JWT_SECRET = require("../config/jwt");


router.post("/login", validate(loginSchema), async (req, res) => {
  const { nombre_usuario, password } = req.body;

  try {
    const result = await pool.query(
      `SELECT id, nombre_usuario, contrasena, correo
       FROM usuarios
       WHERE nombre_usuario = $1`,
      [nombre_usuario]
    );

    // 1. Comprobar si existe el usuario
    if (result.rows.length === 0) {
      return res.status(401).json({
        error: "Credenciales inválidas"
      });
    }

    const user = result.rows[0];

    // 2. Determinar si la contraseña almacenada es un hash bcrypt
    const esHashBcrypt = /^\$2[aby]\$/.test(user.contrasena);

    let passwordValida = false;

    if (esHashBcrypt) {
      // 3. Comparar contraseña con el hash almacenado
      passwordValida = await bcrypt.compare(
        password,
        user.contrasena
      );
    } else {
      // 4. Compatibilidad temporal con cuentas antiguas
      passwordValida = user.contrasena === password;

      if (passwordValida) {
        // Convertir la contraseña antigua a bcrypt
        const nuevoHash = await bcrypt.hash(password, 12);

        await pool.query(
          `UPDATE usuarios
           SET contrasena = $1
           WHERE id = $2`,
          [nuevoHash, user.id]
        );
      }
    }

    // 5. Rechazar credenciales incorrectas
    if (!passwordValida) {
      return res.status(401).json({
        error: "Credenciales inválidas"
      });
    }

    // 6. Obtener roles del usuario
    const rolesResult = await pool.query(
      `SELECT r.id, r.nombre
       FROM usuario_roles ur
       JOIN roles r ON r.id = ur.rol_id
       WHERE ur.usuario_id = $1`,
      [user.id]
    );

    const roles = rolesResult.rows;


    const token = jwt.sign(
      {
        id: user.id,
        nombre_usuario: user.nombre_usuario,
        roles: roles.map((rol) => rol.nombre)
      },
      JWT_SECRET,
      {
        expiresIn: "2h"
      }
    );

    // 8. Responder al cliente sin entregar la contraseña
    return res.status(200).json({
      mensaje: "Inicio de sesión exitoso",
      token,
      usuario: {
        id: user.id,
        nombre_usuario: user.nombre_usuario,
        correo: user.correo,
        roles
      }
    });

  } catch (error) {
    console.error("Error en login:", error);

    return res.status(500).json({
      error: "Error interno del servidor"
    });
  }
});

    // Obtener roles del usuario
    const rolesResult = await pool.query(
      `SELECT r.id, r.nombre 
       FROM usuario_roles ur
       JOIN roles r ON r.id = ur.rol_id
       WHERE ur.usuario_id = $1`,
      [user.id]
    );
    const roles = rolesResult.rows.map(r => ({ id: r.id, nombre: r.nombre }));
    const rolNombre = roles.length > 0 ? roles[0].nombre : null;
    const rolId = roles.length > 0 ? roles[0].id : null;

    // Obtener paciente asociado si existe
    const pacienteResult = await pool.query(
      "SELECT id FROM pacientes WHERE usuario_id = $1",
      [user.id]
    );
    const pacienteId = pacienteResult.rows.length > 0 ? pacienteResult.rows[0].id : null;

    const token = jwt.sign(
      { 
        usuarioId: user.id, 
        nombreUsuario: user.nombre_usuario,
        rolId: rolId,
        rolNombre: rolNombre,
        pacienteId: pacienteId,
        roles: roles
      },
      JWT_SECRET,
      { expiresIn: "2h" }
    );

    await pool.query(
      "INSERT INTO auditoria (usuario_id, accion) VALUES ($1, $2)",
      [user.id, "LOGIN: usuario inició sesión"]
    );

    res.json({ token });
  } catch (err) {
    console.error(err);
    res
      .status(500)
      .json({ error: "Error en login", glosa: err.message || err.toString() });
  }
});


router.post("/registro", validate(registerSchema), async (req, res) => {
  const { nombre_usuario, password, correo, rut } = req.body;

  try {
    // 1. Normalizar RUT antes de procesar
    const normalizedRut = rut ? normalizeRut(rut) : null;

    // 2. Verificar si el RUT ya existe en pacientes
    let pacienteExistente = null;

    if (normalizedRut) {
      const rutCheck = await pool.query(
        "SELECT id, usuario_id FROM pacientes WHERE rut = $1",
        [normalizedRut]
      );

      if (rutCheck.rows.length > 0) {
        pacienteExistente = rutCheck.rows[0];

        if (pacienteExistente.usuario_id) {
          return res.status(400).json({
            error: "RUT ya registrado",
            glosa: "Este RUT ya tiene una cuenta de usuario asociada",
          });
        }
      }
    }

    // 3. Verificar nombre de usuario y correo duplicados
    const usuarioCheck = await pool.query(
      "SELECT id FROM usuarios WHERE nombre_usuario = $1 OR correo = $2",
      [nombre_usuario, correo]
    );

    if (usuarioCheck.rows.length > 0) {
      return res.status(400).json({
        error: "Usuario o correo duplicado",
        glosa: "El nombre de usuario o correo electrónico ya está en uso",
      });
    }

    // 4. Generar hash seguro de la contraseña
    const passwordHash = await bcrypt.hash(password, 12);

    // 5. Crear usuario almacenando el hash, nunca la contraseña original
    const userResult = await pool.query(
      `INSERT INTO usuarios
       (nombre_usuario, contrasena, correo)
       VALUES ($1, $2, $3)
       RETURNING id, nombre_usuario, correo, created_at`,
      [nombre_usuario, passwordHash, correo]
    );

    const user = userResult.rows[0];

    // 6. Asignar rol de paciente
    const rolPacienteResult = await pool.query(
      "SELECT id FROM roles WHERE nombre = 'paciente'"
    );

    if (rolPacienteResult.rows.length > 0) {
      await pool.query(
        "INSERT INTO usuario_roles (usuario_id, rol_id) VALUES ($1, $2)",
        [user.id, rolPacienteResult.rows[0].id]
      );
    }

    // 7. Crear o actualizar paciente si se proporciona RUT
    if (normalizedRut) {
      if (pacienteExistente) {
        await pool.query(
          "UPDATE pacientes SET usuario_id = $1 WHERE rut = $2",
          [user.id, normalizedRut]
        );
      } else {
        await pool.query(
          `INSERT INTO pacientes
           (rut, primer_nombre, apellido_paterno, email,
            fecha_nacimiento, sexo, usuario_id)
           VALUES ($1, $2, $3, $4, '2000-01-01', 'M', $5)`,
          [normalizedRut, nombre_usuario, "", correo, user.id]
        );
      }
    }

    // 8. Registrar auditoría
    await pool.query(
      "INSERT INTO auditoria (usuario_id, accion) VALUES ($1, $2)",
      [user.id, "REGISTRO: nuevo usuario registrado"]
    );

    // 9. Responder sin exponer la contraseña ni su hash
    return res.status(201).json({
      message: "Usuario registrado exitosamente",
      usuario: user,
    });

  } catch (err) {
    console.error("Error en registro:", err);

    if (err.code === "23505") {
      return res.status(400).json({
        error: "Error al registrar",
        glosa: "El nombre de usuario o correo ya existe",
      });
    }

    return res.status(500).json({
      error: "Error al registrar",
      glosa: "No fue posible completar el registro",
    });
  }
});

module.exports = router;
