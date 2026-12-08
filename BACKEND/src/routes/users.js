
const express = require("express");
const { pool } = require("../db");
const jwt = require("jsonwebtoken");
const validate = require("../middleware/validate");
const {
  createUserSchema,
  updateUserSchema
} = require("../validations/users");

const router = express.Router();
const JWT_SECRET = require("../config/jwt");
const bcrypt = require("bcryptjs");
// ==========================================
// AUTENTICACIÓN JWT
// ==========================================

function getUserFromAuthHeader(req) {
  const auth = req.headers.authorization || "";

  if (!auth.startsWith("Bearer ")) {
    return null;
  }

  try {
    return jwt.verify(auth.substring(7), JWT_SECRET);
  } catch {
    return null;
  }
}

// ==========================================
// AUTORIZACIÓN DE ADMINISTRADORES
// ==========================================

async function authorizeAdmin(req, res, next) {
  const authUser = getUserFromAuthHeader(req);

  if (!authUser) {
    return res.status(401).json({
      error: "Debes iniciar sesión"
    });
  }

  try {
    let roles = [];

    if (authUser.empresaId) {
      const result = await pool.query(
        `SELECT eu.rol_id, r.nombre
         FROM empresa_usuarios eu
         LEFT JOIN roles r ON r.id = eu.rol_id
         WHERE eu.usuario_id = $1
         AND eu.empresa_id = $2`,
        [authUser.usuarioId, authUser.empresaId]
      );

      roles = result.rows;
    } else {
      const result = await pool.query(
        `SELECT ur.rol_id, r.nombre
         FROM usuario_roles ur
         JOIN roles r ON r.id = ur.rol_id
         WHERE ur.usuario_id = $1`,
        [authUser.usuarioId]
      );

      roles = result.rows;
    }

    const isAdmin = roles.some(role =>
      Number(role.rol_id) === 1 ||
      ["admin", "administrador"].includes(
        String(role.nombre || "").trim().toLowerCase()
      )
    );

    if (!isAdmin) {
      return res.status(403).json({
        error: "Solo los administradores pueden realizar esta operación"
      });
    }

    req.authUser = authUser;
    next();

  } catch (err) {
    console.error("Error al comprobar permisos:", err);

    return res.status(500).json({
      error: "No se pudieron comprobar los permisos"
    });
  }
}

// ==========================================
// CREAR USUARIO
// Solo administradores
// ==========================================

router.post(
  "/",
  authorizeAdmin,
  validate(createUserSchema),
  async (req, res) => {
    const {
      nombre_usuario,
      contrasena_hash,
      correo,
      rol_id
    } = req.body;

    const authUser = req.authUser;

    try {
	const passwordHash = await bcrypt.hash(contrasena_hash, 12);

	const result = await pool.query(
  	  `INSERT INTO usuarios
           (nombre_usuario, contrasena, correo)
           VALUES ($1, $2, $3)
           RETURNING id, nombre_usuario, correo, created_at`,
          [nombre_usuario, passwordHash, correo]
        );

      const newUser = result.rows[0];

      if (rol_id !== undefined && rol_id !== null) {
        if (authUser.empresaId) {
          await pool.query(
            `INSERT INTO empresa_usuarios
             (empresa_id, usuario_id, rol_id)
             VALUES ($1, $2, $3)`,
            [authUser.empresaId, newUser.id, rol_id]
          );
        } else {
          await pool.query(
            `INSERT INTO usuario_roles
             (usuario_id, rol_id)
             VALUES ($1, $2)`,
            [newUser.id, rol_id]
          );
        }
      }

      await pool.query(
        `INSERT INTO auditoria (usuario_id, accion)
         VALUES ($1, $2)`,
        [
          authUser.usuarioId,
          `USUARIOS_CREAR: creó usuario ${nombre_usuario}`
        ]
      );

      return res.status(201).json(newUser);

    } catch (err) {
      console.error("Error al crear usuario:", err);

      return res.status(500).json({
        error: "Error interno al crear usuario"
      });
    }
  }
);

// ==========================================
// LISTAR USUARIOS
// Solo administradores
// ==========================================

router.get("/", authorizeAdmin, async (req, res) => {
  try {
    let result;

    if (req.authUser.empresaId) {
      result = await pool.query(
        `SELECT u.id, u.nombre_usuario, u.correo, u.created_at
         FROM usuarios u
         INNER JOIN empresa_usuarios eu ON eu.usuario_id = u.id
         WHERE eu.empresa_id = $1
         ORDER BY u.id DESC`,
        [req.authUser.empresaId]
      );
    } else {
      result = await pool.query(
        `SELECT id, nombre_usuario, correo, created_at
         FROM usuarios
         ORDER BY id DESC`
      );
    }

    return res.json(result.rows);

  } catch (err) {
    console.error("Error al listar usuarios:", err);

    return res.status(500).json({
      error: "Error interno al listar usuarios"
    });
  }
});

// ==========================================
// OBTENER USUARIO POR ID
// ==========================================

router.get("/:id", async (req, res) => {
  const authUser = getUserFromAuthHeader(req);
  const usuarioId = Number(req.params.id);

  if (!authUser) {
    return res.status(401).json({
      error: "Debes iniciar sesión"
    });
  }

  if (!Number.isInteger(usuarioId) || usuarioId <= 0) {
    return res.status(400).json({
      error: "ID de usuario inválido"
    });
  }

  try {
    if (authUser.empresaId) {
      const result = await pool.query(
        `SELECT
           u.id,
           u.nombre_usuario,
           u.correo,
           u.created_at,
           eu.rol_id,
           r.nombre AS rol_nombre
         FROM usuarios u
         INNER JOIN empresa_usuarios eu
           ON eu.usuario_id = u.id
         LEFT JOIN roles r ON r.id = eu.rol_id
         WHERE u.id = $1
         AND eu.empresa_id = $2`,
        [usuarioId, authUser.empresaId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: "Usuario no encontrado"
        });
      }

      const usuario = result.rows[0];

      if (Number(usuario.rol_id) === 1) {
        const adminCount = await pool.query(
          `SELECT COUNT(*) AS count
           FROM empresa_usuarios
           WHERE empresa_id = $1
           AND rol_id = 1`,
          [authUser.empresaId]
        );

        usuario.es_unico_administrador =
          Number(adminCount.rows[0].count) === 1;
      } else {
        usuario.es_unico_administrador = false;
      }

      return res.json(usuario);
    }

    const userRolesResult = await pool.query(
      `SELECT r.nombre
       FROM usuario_roles ur
       JOIN roles r ON r.id = ur.rol_id
       WHERE ur.usuario_id = $1`,
      [authUser.usuarioId]
    );

    const userRoles = userRolesResult.rows.map(role =>
      String(role.nombre).toLowerCase()
    );

    const isAdminOrMedico =
      userRoles.includes("admin") ||
      userRoles.includes("administrador") ||
      userRoles.includes("medico");

    const isOwner =
      Number(authUser.usuarioId) === usuarioId;

    if (!isAdminOrMedico && !isOwner) {
      return res.status(403).json({
        error: "No tienes permisos para consultar este usuario"
      });
    }

    const result = await pool.query(
      `SELECT
         u.id,
         u.nombre_usuario,
         u.correo,
         u.created_at,
         ur.rol_id,
         r.nombre AS rol_nombre
       FROM usuarios u
       LEFT JOIN usuario_roles ur ON ur.usuario_id = u.id
       LEFT JOIN roles r ON r.id = ur.rol_id
       WHERE u.id = $1
       LIMIT 1`,
      [usuarioId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Usuario no encontrado"
      });
    }

    const usuario = result.rows[0];
    usuario.es_unico_administrador = false;

    return res.json(usuario);

  } catch (err) {
    console.error("Error al obtener usuario:", err);

    return res.status(500).json({
      error: "Error interno al obtener usuario"
    });
  }
});

// ==========================================
// ACTUALIZAR USUARIO
// ==========================================

router.put(
  "/:id",
  validate(updateUserSchema),
  async (req, res) => {
    const authUser = getUserFromAuthHeader(req);
    const usuarioId = Number(req.params.id);

    if (!authUser) {
      return res.status(401).json({
        error: "Debes iniciar sesión"
      });
    }

    if (!Number.isInteger(usuarioId) || usuarioId <= 0) {
      return res.status(400).json({
        error: "ID de usuario inválido"
      });
    }

    const {
      nombre_usuario,
      contrasena_hash,
      correo,
      rol_id
    } = req.body;

    try {
      const passwordHash = contrasena_hash !== undefined
        ? await bcrypt.hash(contrasena_hash, 12)
        : undefined;
      if (authUser.empresaId) {
        return await updateUsuarioEmpresa(
          req,
          res,
          authUser,
          usuarioId,
          {
            nombre_usuario,
            contrasena_hash: passwordHash,
            correo,
            rol_id
          }
        );
      }

      return await updateUsuarioSistemaMedico(
        req,
        res,
        authUser,
        usuarioId,
        {
          nombre_usuario,
          contrasena_hash,
          correo,
          rol_id
        }
      );

    } catch (err) {
      console.error("Error al actualizar usuario:", err);

      return res.status(500).json({
        error: "Error interno al actualizar usuario"
      });
    }
  }
);

// ==========================================
// ACTUALIZAR USUARIO DE EMPRESA
// ==========================================

async function updateUsuarioEmpresa(
  req,
  res,
  authUser,
  usuarioId,
  {
    nombre_usuario,
    contrasena_hash: passwordHash,
    correo,
    rol_id
  }
) {
  const authUserRoleResult = await pool.query(
    `SELECT eu.rol_id, r.nombre AS rol_nombre
     FROM empresa_usuarios eu
     LEFT JOIN roles r ON r.id = eu.rol_id
     WHERE eu.usuario_id = $1
     AND eu.empresa_id = $2`,
    [authUser.usuarioId, authUser.empresaId]
  );

  if (authUserRoleResult.rows.length === 0) {
    return res.status(403).json({
      error: "No tienes permisos en esta empresa"
    });
  }

  const authRole = authUserRoleResult.rows[0];

  const isAdmin =
    Number(authRole.rol_id) === 1 ||
    ["admin", "administrador"].includes(
      String(authRole.rol_nombre || "").toLowerCase()
    );

  if (!isAdmin) {
    return res.status(403).json({
      error: "Solo los administradores pueden editar usuarios"
    });
  }

  if (
    rol_id !== undefined &&
    Number(authUser.usuarioId) === usuarioId
  ) {
    return res.status(403).json({
      error: "No puedes cambiar tu propio rol"
    });
  }

  if (rol_id !== undefined) {
    const usuarioActual = await pool.query(
      `SELECT rol_id
       FROM empresa_usuarios
       WHERE usuario_id = $1
       AND empresa_id = $2`,
      [usuarioId, authUser.empresaId]
    );

    if (usuarioActual.rows.length > 0) {
      const esAdminActual =
        Number(usuarioActual.rows[0].rol_id) === 1;

      if (esAdminActual) {
        const adminCount = await pool.query(
          `SELECT COUNT(*) AS count
           FROM empresa_usuarios
           WHERE empresa_id = $1
           AND rol_id = 1`,
          [authUser.empresaId]
        );

        if (
          Number(adminCount.rows[0].count) === 1 &&
          Number(rol_id) !== 1
        ) {
          return res.status(400).json({
            error: "No se puede modificar el rol del único administrador"
          });
        }
      }
    }
  }

  const updateFields = [];
  const updateValues = [];
  let paramIndex = 1;

  if (nombre_usuario !== undefined) {
    updateFields.push(`nombre_usuario = $${paramIndex++}`);
    updateValues.push(nombre_usuario);
  }

  if (contrasena_hash !== undefined) {
    updateFields.push(`contrasena = $${paramIndex++}`);
    updateValues.push(contrasena_hash);
  }

  if (correo !== undefined) {
    updateFields.push(`correo = $${paramIndex++}`);
    updateValues.push(correo);
  }

  if (updateFields.length > 0) {
    updateValues.push(usuarioId);

    const result = await pool.query(
      `UPDATE usuarios
       SET ${updateFields.join(", ")}
       WHERE id = $${paramIndex}
       AND EXISTS (
         SELECT 1 FROM empresa_usuarios
         WHERE usuario_id = usuarios.id
         AND empresa_id = $${paramIndex + 1}
       )
       RETURNING id`,
      [...updateValues, authUser.empresaId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Usuario no encontrado en esta empresa"
      });
    }
  }

  if (rol_id !== undefined) {
    const result = await pool.query(
      `UPDATE empresa_usuarios
       SET rol_id = $1
       WHERE usuario_id = $2
       AND empresa_id = $3`,
      [rol_id, usuarioId, authUser.empresaId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({
        error: "Usuario no encontrado en esta empresa"
      });
    }
  }

  const usuarioResult = await pool.query(
    `SELECT
       u.id,
       u.nombre_usuario,
       u.correo,
       u.created_at,
       eu.rol_id,
       r.nombre AS rol_nombre
     FROM usuarios u
     INNER JOIN empresa_usuarios eu
       ON eu.usuario_id = u.id
     LEFT JOIN roles r ON r.id = eu.rol_id
     WHERE u.id = $1
     AND eu.empresa_id = $2`,
    [usuarioId, authUser.empresaId]
  );

  await pool.query(
    `INSERT INTO auditoria (usuario_id, accion)
     VALUES ($1, $2)`,
    [
      authUser.usuarioId,
      `USUARIOS_ACTUALIZAR: actualizó usuario ID ${usuarioId}`
    ]
  );

  return res.json(usuarioResult.rows[0]);
}

// ==========================================
// ACTUALIZAR USUARIO DEL SISTEMA MÉDICO
// ==========================================

async function updateUsuarioSistemaMedico(
  req,
  res,
  authUser,
  usuarioId,
  {
    nombre_usuario,
    contrasena_hash,
    correo,
    rol_id
  }
) {
  const userRolesResult = await pool.query(
    `SELECT r.nombre
     FROM usuario_roles ur
     JOIN roles r ON r.id = ur.rol_id
     WHERE ur.usuario_id = $1`,
    [authUser.usuarioId]
  );

  const userRoles = userRolesResult.rows.map(role =>
    String(role.nombre).trim().toLowerCase()
  );

  const isAdmin =
    userRoles.includes("admin") ||
    userRoles.includes("administrador");

  const isOwner =
    Number(authUser.usuarioId) === usuarioId;

  // Un usuario solo puede editar sus propios datos.
  // Un administrador puede editar a otros usuarios.
  if (!isAdmin && !isOwner) {
    return res.status(403).json({
      error: "Solo puedes actualizar tus propios datos"
    });
  }

  // Solo un administrador puede asignar o modificar roles.
  if (rol_id !== undefined && !isAdmin) {
    return res.status(403).json({
      error: "Solo un administrador puede cambiar roles"
    });
  }

  if (rol_id !== undefined && isOwner) {
    return res.status(403).json({
      error: "No puedes cambiar tu propio rol"
    });
  }

  const updateFields = [];
  const updateValues = [];
  let paramIndex = 1;

  if (nombre_usuario !== undefined) {
    updateFields.push(`nombre_usuario = $${paramIndex++}`);
    updateValues.push(nombre_usuario);
  }

  if (contrasena_hash !== undefined) {
    updateFields.push(`contrasena = $${paramIndex++}`);
    updateValues.push(contrasena_hash);
  }

  if (correo !== undefined) {
    updateFields.push(`correo = $${paramIndex++}`);
    updateValues.push(correo);
  }

  if (updateFields.length > 0) {
    updateValues.push(usuarioId);

    const result = await pool.query(
      `UPDATE usuarios
       SET ${updateFields.join(", ")}
       WHERE id = $${paramIndex}
       RETURNING id`,
      updateValues
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Usuario no encontrado"
      });
    }
  }

  if (rol_id !== undefined) {
    const existingUser = await pool.query(
      "SELECT id FROM usuarios WHERE id = $1",
      [usuarioId]
    );

    if (existingUser.rows.length === 0) {
      return res.status(404).json({
        error: "Usuario no encontrado"
      });
    }

    await pool.query(
      "DELETE FROM usuario_roles WHERE usuario_id = $1",
      [usuarioId]
    );

    await pool.query(
      `INSERT INTO usuario_roles (usuario_id, rol_id)
       VALUES ($1, $2)`,
      [usuarioId, rol_id]
    );
  }

  const usuarioResult = await pool.query(
    `SELECT
       u.id,
       u.nombre_usuario,
       u.correo,
       u.created_at,
       ur.rol_id,
       r.nombre AS rol_nombre
     FROM usuarios u
     LEFT JOIN usuario_roles ur ON ur.usuario_id = u.id
     LEFT JOIN roles r ON r.id = ur.rol_id
     WHERE u.id = $1
     LIMIT 1`,
    [usuarioId]
  );

  await pool.query(
    `INSERT INTO auditoria (usuario_id, accion)
     VALUES ($1, $2)`,
    [
      authUser.usuarioId,
      `USUARIOS_ACTUALIZAR: actualizó usuario ID ${usuarioId}`
    ]
  );

  return res.json(usuarioResult.rows[0]);
}

// ==========================================
// ELIMINAR USUARIO
// Solo administradores
// ==========================================

router.delete("/:id", authorizeAdmin, async (req, res) => {
  const usuarioId = Number(req.params.id);
  const authUser = req.authUser;

  if (!Number.isInteger(usuarioId) || usuarioId <= 0) {
    return res.status(400).json({
      error: "ID de usuario inválido"
    });
  }

  if (Number(authUser.usuarioId) === usuarioId) {
    return res.status(400).json({
      error: "No puedes eliminar tu propia cuenta"
    });
  }

  try {
    let result;

    if (authUser.empresaId) {
      // Quitar al usuario de la empresa sin borrar
      // su cuenta global ni sus relaciones con otras empresas.
      result = await pool.query(
        `DELETE FROM empresa_usuarios
         WHERE usuario_id = $1
         AND empresa_id = $2
         RETURNING usuario_id`,
        [usuarioId, authUser.empresaId]
      );
    } else {
      result = await pool.query(
        `DELETE FROM usuarios
         WHERE id = $1
         RETURNING id`,
        [usuarioId]
      );
    }

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Usuario no encontrado"
      });
    }

    await pool.query(
      `INSERT INTO auditoria (usuario_id, accion)
       VALUES ($1, $2)`,
      [
        authUser.usuarioId,
        `USUARIOS_ELIMINAR: eliminó usuario ID ${usuarioId}`
      ]
    );

    return res.json({
      deleted: true
    });

  } catch (err) {
    console.error("Error al eliminar usuario:", err);

    return res.status(500).json({
      error: "Error interno al eliminar usuario"
    });
  }
});

module.exports = router;

