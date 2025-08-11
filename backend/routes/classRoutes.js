import express from 'express';
import Class from '../models/Class.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import { verifyToken } from './authRoutes.js';
import mongoose from 'mongoose';

const router = express.Router();

// Create new class
router.post('/create', async (req, res) => {
  try {
    const {
      classStrength,
      boys,
      girls,
      course,
      university,
      year,
      semester,
      teacherId,
      subjects // Now includes period
    } = req.body;

    console.log('Received payload:', req.body);

    // Validate teacherId
    if (!mongoose.Types.ObjectId.isValid(teacherId)) {
      return res.status(400).json({ message: 'Invalid class teacher ID format' });
    }

    // Check if teacher exists in Faculty collection
    const teacher = await Faculty.findOne({ user: teacherId }).populate('user');
    if (!teacher) {
      return res.status(404).json({ message: 'Class teacher not found in Faculty collection' });
    }

    // Validate subjects
    if (!subjects || subjects.length === 0) {
      return res.status(400).json({ message: 'At least one subject is required' });
    }

    // Validate each subject's teacherId and period, map to schema
    const formattedSubjects = subjects.map(subject => ({
      name: subject.name,
      teacher: subject.teacherId,
      period: subject.period
    }));

    const teacherIds = new Set([teacherId, ...subjects.map(s => s.teacherId)]); // Include class teacher and subject teachers
    for (const subject of formattedSubjects) {
      if (!subject.name || !subject.teacher || !subject.period) {
        return res.status(400).json({ message: `Invalid subject data: ${subject.name || 'Unnamed subject'} is missing name, teacher ID, or period` });
      }
      if (!mongoose.Types.ObjectId.isValid(subject.teacher)) {
        return res.status(400).json({ message: `Invalid teacher ID format for subject ${subject.name}` });
      }
      if (isNaN(subject.period) || subject.period < 1 || subject.period > 8) {
        return res.status(400).json({ message: `Invalid period for subject ${subject.name}: must be between 1 and 8` });
      }
      const subjectTeacher = await Faculty.findOne({ user: subject.teacher }).populate('user');
      if (!subjectTeacher) {
        return res.status(404).json({ message: `Teacher not found for subject ${subject.name}` });
      }
    }

    // Generate class code
    const classCode = Class.generateClassCode(university, course, year, semester);

    // Check if class code already exists
    const existingClass = await Class.findOne({ classCode });
    if (existingClass) {
      return res.status(400).json({ message: 'Class with this code already exists' });
    }

    // Generate simple sequential classId
    const lastClass = await Class.findOne().sort({ createdAt: -1 });
    let nextClassId = '00001';
    if (lastClass && lastClass.classId) {
      const lastId = parseInt(lastClass.classId);
      nextClassId = String(lastId + 1).padStart(5, '0');
    }

    // Create new class
    const newClass = new Class({
      classCode,
      university,
      course,
      year,
      semester,
      teacher: teacherId,
      classStrength,
      boys,
      girls,
      subjects: formattedSubjects,
      classId: nextClassId
    });

    await newClass.save();

    // Update Faculty documents with the new class ID
    await Faculty.updateMany(
      { user: { $in: Array.from(teacherIds) } },
      { $addToSet: { classes: newClass._id } }
    );

    // Populate teacher details for response
    const populatedClass = await Class.findById(newClass._id)
      .populate('teacher')
      .populate('subjects.teacher');

    res.status(201).json({
      message: 'Class created successfully',
      classCode,
      classId: newClass.classId,
      simpleId: newClass.classId,
      teacher: populatedClass.teacher,
      subjects: populatedClass.subjects
    });
  } catch (error) {
    console.error('Class creation error:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack,
      name: error.name
    });

    if (error.name === 'ValidationError') {
      const validationErrors = Object.values(error.errors).map(err => err.message);
      return res.status(400).json({ 
        message: 'Validation failed', 
        errors: validationErrors 
      });
    }

    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern)[0];
      return res.status(400).json({ 
        message: `${field} already exists` 
      });
    }

    res.status(500).json({ 
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Debug route to check all classes
// Get classes assigned to the authenticated teacher
router.get('/my-class', verifyToken, async (req, res) => {
  try {
    console.log('=== GET MY CLASSES START ===');
    console.log('User:', req.user);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ message: 'Access denied - not a teacher' });
    }

    // Convert userId to ObjectId
    let userId;
    try {
      userId = mongoose.Types.ObjectId.createFromHexString(req.user.userId.toString());
    } catch (error) {
      console.error('Invalid userId format:', req.user.userId, error);
      return res.status(400).json({ message: 'Invalid user ID format' });
    }

    // Find Faculty document
    const faculty = await Faculty.findOne({ user: userId });
    if (!faculty) {
      console.log('Faculty not found for userId:', userId.toString());
      return res.status(404).json({ message: 'Faculty profile not found' });
    }

    console.log('Faculty found:', {
      facultyId: faculty._id.toString(),
      classes: faculty.classes.map(cls => cls.toString())
    });

    // Find classes assigned to the teacher
    const classes = await Class.find({
      $or: [
        { teacher: userId },
        { 'subjects.teacher': userId }
      ]
    }).select('classCode classId university course subjects teacher workingDays studentIds');

    if (!classes.length) {
      console.log('No classes found for teacher:', userId.toString());
      return res.status(200).json({ classes: [] });
    }

    console.log('Classes found:', classes.map(cls => cls.classCode));
    let subjects = classes.map(cls => cls.subjects);
    // Filter subjects by teacher if needed
    subjects = subjects[0].filter(s => s.teacher.toString() === userId.toString());
    // subjects.forEach((cls) => {
    //   cls.subjects = cls.subjects.filter(subject => subject.teacher.toString() === userId.toString());
    // });

    // classes.subjects = classes.subjects.filter((subject) => subjtsect.teacher.toString() === userId.toString());
    // Format response
    const classData = classes.map(cls => ({
      _id: cls._id,
      classCode: cls.classCode,
      classId: cls.classId,
      university: cls.university,
      course: cls.course,
      subjects: subjects,
      teacher: cls.teacher,
      workingDays: cls.workingDays || 100,
      studentCount: cls.studentIds?.length || 0,
      students: cls.studentIds || []
    }));

    res.json({ classes: classData });
  } catch (error) {
    console.error('Get my classes error:', error);
    res.status(500).json({
      message: 'Server error',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

// Debug endpoint to verify class data
router.get('/debug-classes', verifyToken, async (req, res) => {
  try {
    console.log('=== DEBUG CLASSES START ===');
    console.log('User:', req.user);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ message: 'Access denied - not a teacher' });
    }

    const userId = mongoose.Types.ObjectId.createFromHexString(req.user.userId.toString());
    const faculty = await Faculty.findOne({ user: userId });
    const classes = await Class.find({
      $or: [
        { teacher: userId },
        { 'subjects.teacher': userId }
      ]
    });

    res.json({
      faculty: faculty ? {
        _id: faculty._id,
        user: faculty.user,
        classes: faculty.classes
      } : null,
      classes: classes.map(cls => ({
        _id: cls._id,
        classCode: cls.classCode,
        classId: cls.classId,
        teacher: cls.teacher,
        subjects: cls.subjects
      }))
    });
  } catch (error) {
    console.error('Debug classes error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get all classes for admin dashboard
router.get('/', async (req, res) => {
  try {
    const classes = await Class.find({}, {
      classId: 1,
      classCode: 1,
      university: 1,
      course: 1,
      year: 1,
      semester: 1,
      teacher: 1,
      classStrength: 1,
      boys: 1,
      girls: 1,
      subjects: 1,
      workingDays: 1,
      createdAt: 1,
      isActive: 1
    })
      .populate('teacher')
      .populate('subjects.teacher')
      .sort({ createdAt: -1 });

    res.json({ 
      classes: classes.map(cls => ({
        ...cls.toObject(),
        teacherName: cls.teacher ? cls.teacher.name : null,
        teacherUsername: cls.teacher ? cls.teacher.username : null,
        subjects: cls.subjects.map(subject => ({
          name: subject.name,
          teacherId: subject.teacher ? subject.teacher._id : null,
          teacherName: subject.teacher ? subject.teacher.name : null,
          period: subject.period
        }))
      }))
    });
  } catch (error) {
    console.error('Get all classes error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Get class details by classId (public route)
router.get('/id/:classId', async (req, res) => {
  try {
    const { classId } = req.params;
    const classDoc = await Class.findOne({ classId })
      .populate('studentIds')
      .populate('teacher')
      .populate('subjects.teacher');
    
    if (!classDoc) {
      return res.status(404).json({ message: 'Class not found' });
    }

    console.log('Class found:', classDoc);

    res.json({ 
      class: {
        ...classDoc.toObject(),
        teacherName: classDoc.teacher ? classDoc.teacher.name : null,
        subjects: classDoc.subjects.map(subject => ({
          name: subject.name,
          teacherId: subject.teacher ? subject.teacher._id : null,
          teacherName: subject.teacher ? subject.teacher.name : null,
          period: subject.period
        }))
      }
    });
  } catch (error) {
    console.error('Get class by classId error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});
router.get('/:classId', verifyToken, async (req, res) => {
  try {
    const { classId } = req.params;

    const classDoc = await Class.findOne({ classId })
      .populate('studentIds')
      .populate('teacher')
      .populate('subjects.teacher');
    
    if (!classDoc) {
      console.log(`Class not found for classId: ${classId}`);
      return res.status(404).json({ message: 'Class not found' });
    }

    // Check if user has permission to view this class
    if (req.user.role === 'faculty') {
      const faculty = await Faculty.findOne({ user: req.user.userId });
      if (!faculty || !faculty.classes.some(cls => cls.toString() === classDoc._id.toString())) {
        console.log(`Access denied for teacher: ${req.user.userId}, classId: ${classId}`);
        return res.status(403).json({ message: 'Access denied' });
      }
    }

    res.json({
      classInfo: {
        classId: classDoc.classId,
        classCode: classDoc.classCode,
        university: classDoc.university,
        course: classDoc.course,
        year: classDoc.year,
        semester: classDoc.semester,
        teacherId: classDoc.teacher ? classDoc.teacher._id : null,
        teacherName: classDoc.teacher ? classDoc.teacher.name : null,
        classStrength: classDoc.classStrength,
        boys: classDoc.boys,
        girls: classDoc.girls,
        totalStudents: classDoc.studentIds.length,
        isClassTeacher: classDoc.teacher && classDoc.teacher._id.toString() === req.user.userId,
        subjects: classDoc.subjects
          .filter(subject => req.user.role !== 'faculty' || 
            (subject.teacher && (subject.teacher._id.toString() === req.user.userId || 
                                classDoc.teacher._id.toString() === req.user.userId)))
          .map(subject => ({
            name: subject.name,
            teacherId: subject.teacher ? subject.teacher._id : null,
            teacherName: subject.teacher ? subject.teacher.name : null,
            period: subject.period
          }))
      }
    });
  } catch (error) {
    console.error('Get class error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Delete class by classId
router.delete('/:classId', verifyToken, async (req, res) => {
  try {
    const { classId } = req.params;

    // Check if user has permission (e.g., admin role)
    if (req.user.role !== 'admin') {
      console.log(`Access denied for user: ${req.user.userId}, role: ${req.user.role}`);
      return res.status(403).json({ message: 'Access denied - admin only' });
    }

    const deletedClass = await Class.findOneAndDelete({ classId });
    
    if (!deletedClass) {
      console.log(`Class not found for classId: ${classId}`);
      return res.status(404).json({ message: 'Class not found' });
    }

    // Remove class from Faculty documents
    await Faculty.updateMany(
      { classes: deletedClass._id },
      { $pull: { classes: deletedClass._id } }
    );

    // Delete associated students
    await Student.deleteMany({ classCode: deletedClass.classCode });

    res.json({ message: 'Class and associated students deleted successfully' });
  } catch (error) {
    console.error('Delete class error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});
// Get class statistics
router.get('/:classCode/stats', verifyToken, async (req, res) => {
  try {
    const { classCode } = req.params;

    const classDoc = await Class.findOne({ classCode });
    if (!classDoc) {
      return res.status(404).json({ message: 'Class not found' });
    }

    // Check if user has permission to view stats
    if (req.user.role === 'faculty') {
      const faculty = await Faculty.findOne({ user: req.user.userId });
      if (!faculty || !faculty.classes.some(cls => cls.toString() === classDoc._id.toString())) {
        return res.status(403).json({ message: 'Access denied' });
      }
    }

    const students = await Student.find({ classCode });
    
    if (students.length === 0) {
      return res.json({
        totalStudents: 0,
        averageAttendance: 0,
        passRate: 0,
        averageMarks: 0
      });
    }

    // Calculate statistics
    const totalStudents = students.length;
    const totalAttendance = students.reduce((sum, student) => sum + student.getAttendancePercentage(), 0);
    const averageAttendance = Math.round(totalAttendance / totalStudents);

    const passedStudents = students.filter(student => {
      const avgMarks = student.getAverageMarks('semester');
      return avgMarks >= 50;
    }).length;
    const passRate = Math.round((passedStudents / totalStudents) * 100);

    const totalMarks = students.reduce((sum, student) => sum + student.getAverageMarks('semester'), 0);
    const averageMarks = Math.round(totalMarks / totalStudents);

    res.json({
      totalStudents,
      averageAttendance,
      passRate,
      averageMarks
    });
  } catch (error) {
    console.error('Get class stats error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Update working days for a class
router.put('/:classId/working-days', async (req, res) => {
  try {
    console.log("Request for updating working days received:", req.body);

    const { classId } = req.params;
    const { workingDays } = req.body;

    if (!workingDays || workingDays < 50 || workingDays > 365) {
      return res.status(400).json({ message: 'Working days must be between 50 and 365' });
    }

    console.log('Updating working days for class:', classId, 'to', workingDays);
    // First check if working days are already set
    const existingClass = await Class.findOne({ classId });
    console.log('Existing class found:', existingClass);
    
    if (!existingClass) {
      return res.status(404).json({ message: 'Class not found' });
    }
    
    // If working days are already set, don't allow changes
    if (existingClass.workingDays && existingClass.workingDaysLocked) {
      return res.status(400).json({ 
        message: 'Working days have already been set and cannot be changed',
        class: existingClass.toObject()
      });
    }

    // Update with working days and lock it
    const updatedClass = await Class.findOneAndUpdate(
      { classId },
      { 
        workingDays: workingDays,
        workingDaysLocked: true
      },
      { new: true }
    ).populate('teacher').populate('subjects.teacher');

    if (!updatedClass) {
      return res.status(404).json({ message: 'Class not found' });
    }

    res.json({ 
      message: 'Working days updated successfully and locked',
      class: {
        ...updatedClass.toObject(),
        teacherName: updatedClass.teacher ? updatedClass.teacher.name : null,
        subjects: updatedClass.subjects.map(subject => ({
          name: subject.name,
          teacherId: subject.teacher ? subject.teacher._id : null,
          teacherName: subject.teacher ? subject.teacher.name : null,
          period: subject.period
        }))
      }
    });
  } catch (error) {
    console.error('Update working days error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;