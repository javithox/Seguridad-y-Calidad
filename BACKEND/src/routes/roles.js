
const express = require('express');
const { pool } = require('../db');
const jwt = require('jsonwebtoken');
const router = express.Router();
const JWT_SECRET = require('../config/jwt');

// Obtener usuario desde el token JWT
function getUserFromAuthHeader(req) {
  const auth = req.headers.authorization || '';

  if (!auth.startsWith('Bearer ')) {
    return null;
  }

  try {
    const token = auth.substring(7);
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

// Permitir operaciones administrativas solamente
function authorizeAdmin(req, res, next) {
  const authUser = getUserFromAuthHeader(req);

  if (!authUser) {
    return res.status(401).json({
      error: 'Debes iniciar sesión para realizar esta operación'
    });
  }

  const roleNames = [
    authUser.rolNombre,
    ...(Array.isArray(authUser.roles)
      ? authUser.roles.map(role =>
          typeof role === 'string' ? role : role?.nombre
        )
      : [])
  ];

  const isAdmin = roleNames.some(role =>
    ['admin', 'administrador'].includes(
      String(role || '').trim().toLowerCase()
    )
  );

  if (!isAdmin) {
    return res.status(403).json({
      error: 'No tienes permisos de administrador'
    });
  }

  req.authUser = authUser;
  next();
}

// CREAR ROL: solamente administrador
router.post('/', authorizeAdmin, async (req, res) => {
  const { nombre } = req.body;

  if (!nombre || typeof nombre !== 'string' || !nombre.trim()) {
    return res.status(400).json({
      error: 'El nombre del rol es obligatorio'
    });
  }

  try {
    const nombreRol = nombre.trim();

    const result = await pool.query(
      'INSERT INTO roles (nombre) VALUES ($1) RETURNING *',
      [nombreRol]
    );

    await pool.query(
      'INSERT INTO auditoria (usuario_id, accion) VALUES ($1, $2)',
      [
        req.authUser.usuarioId,
        `ROLES_CREAR: creó rol ${nombreRol}`
      ]
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error al crear rol:', err);
    res.status(500).json({
      error: 'Error interno al crear rol'
    });
  }
});

// LISTAR ROLES
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM roles ORDER BY id DESC'
    );

    res.json(result.rows);
  } catch (err) {
    console.error('Error al listar roles:', err);
    res.status(500).json({
      error: 'Error interno al listar roles'
    });
  }
});

// OBTENER UN ROL
router.get('/:id', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM roles WHERE id = $1',
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Rol no encontrado'
      });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error al obtener rol:', err);
    res.status(500).json({
      error: 'Error interno al obtener rol'
    });
  }
});

// ACTUALIZAR ROL: solamente administrador
router.put('/:id', authorizeAdmin, async (req, res) => {
  const { nombre } = req.body;

  if (!nombre || typeof nombre !== 'string' || !nombre.trim()) {
    return res.status(400).json({
      error: 'El nombre del rol es obligatorio'
    });
  }

  try {
    const result = await pool.query(
      'UPDATE roles SET nombre = $1 WHERE id = $2 RETURNING *',
      [nombre.trim(), req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Rol no encontrado'
      });
    }

    await pool.query(
      'INSERT INTO auditoria (usuario_id, accion) VALUES ($1, $2)',
      [
        req.authUser.usuarioId,
        `ROLES_ACTUALIZAR: actualizó rol ID ${req.params.id}`
      ]
    );

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error al actualizar rol:', err);
    res.status(500).json({
      error: 'Error interno al actualizar rol'
    });
  }
});

// ELIMINAR ROL: solamente administrador
router.delete('/:id', authorizeAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM roles WHERE id = $1 RETURNING *',
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Rol no encontrado'
      });
    }

    await pool.query(
      'INSERT INTO auditoria (usuario_id, accion) VALUES ($1, $2)',
      [
        req.authUser.usuarioId,
        `ROLES_ELIMINAR: eliminó rol ID ${req.params.id}`
      ]
    );

    res.json({
      deleted: true
    });
  } catch (err) {
    console.error('Error al eliminar rol:', err);
    res.status(500).json({
      error: 'Error interno al eliminar rol'
    });
  }
});

module.exports = router;

