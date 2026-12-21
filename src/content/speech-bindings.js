// Static replacements for the Vosk build's Emscripten/Embind dispatchers.
// The generated loader creates these functions from strings at runtime.
// Keep the same wire types and object lifetimes using ordinary JS closures.
/* global throwBindingError, runDestructors, __emval_lookupTypes, __emval_addMethodCaller */
function craftInvokerFunction(name, types, owner, invoke, target) {
  const method = types[1] !== null && owner !== null
  const args = types.slice(method ? 1 : 2)
  const stack = args.some((type) => type.destructorFunction === undefined)
  return function (...values) {
    if (values.length !== types.length - 2) throwBindingError('Invalid argument count for ' + name)
    if (method) values.unshift(this)
    const destructors = stack ? [] : null
    const wire = []
    let result
    try {
      for (const [index, type] of args.entries()) wire.push(type.toWireType(destructors, values[index]))
      result = invoke(target, ...wire)
    } finally {
      if (stack) runDestructors(destructors)
      else wire.forEach((v, i) => args[i].destructorFunction?.(v))
    }
    if (types[0].name !== 'void') return types[0].fromWireType(result)
  }
}

function __emval_get_method_caller(count, offset) {
  const [output, ...types] = __emval_lookupTypes(count, offset)
  return __emval_addMethodCaller((handle, name, destructors, ptr) => {
    const args = []
    let result
    try {
      for (const type of types) {
        args.push(type.readValueFromPointer(ptr))
        ptr += type.argPackAdvance
      }
      result = handle[name](...args)
    } finally {
      args.forEach((v, i) => types[i].deleteObject?.(v))
    }
    if (!output.isVoid) return output.toWireType(destructors, result)
  })
}
