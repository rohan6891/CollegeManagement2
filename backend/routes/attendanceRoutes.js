import express from 'express';
import Attendance from '../models/Attendance.js';
import Student from '../models/Student.js';
import Class from '../models/Class.js';
import Faculty from '../models/Faculty.js';
import { verifyToken } from './authRoutes.js';
import mongoose from 'mongoose';

const router = express.Router();

// Take attendance for a subject
router.post('/take', verifyToken, async (req, res) => {
  try {
    console.log('=== TAKE ATTENDANCE START ===');
    console.log('User:', req.user);
    console.log('Request body:', req.body);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ error: 'Access denied - not a teacher' });
    }

    const { subject, period, date, attendanceData, classCode, classId } = req.body;

    if (!subject || !period || !date || !attendanceData || !Array.isArray(attendanceData) || !classCode || !classId) {
      console.log('Missing fields:', { subject, period, date, attendanceData, classCode, classId });
      return res.status(400).json({ error: 'Missing required fields: subject, period, date, attendanceData, classCode, classId' });
    }

    if (isNaN(period) || period < 1 || period > 8) {
      console.log('Invalid period:', period);
      return res.status(400).json({ error: 'Invalid period: must be between 1 and 8' });
    }

    // Verify class exists and matches classCode
    const classDoc = await Class.findOne({ classId });
    if (!classDoc) {
      console.log('Class not found for classId:', classId);
      return res.status(404).json({ error: 'Class not found' });
    }
    if (classDoc.classCode !== classCode) {
      console.log(`Class code mismatch: expected ${classDoc.classCode}, got ${classCode}`);
      return res.status(400).json({ error: 'Class code does not match class ID' });
    }

    // Verify teacher is assigned to the class
    const faculty = await Faculty.findOne({ user: req.user.userId });
    if (!faculty || !faculty.classes.some(cls => cls.toString() === classDoc._id.toString())) {
      console.log('Teacher not assigned to class:', { classCode, classId, teacher: req.user.userId });
      return res.status(403).json({ error: 'Access denied - teacher not assigned to this class' });
    }

    // Verify teacher is assigned to the subject and period
    console.log('Checking if teacher is assigned to subject and period:', { classCode, classId, subject, period, teacher: req.user.userId });
    console.log("Statements: ", classDoc.subjects);
    if (!classDoc.subjects.filter(s => s.name === subject && s.teacher.toString() === req.user.userId && s.period === period)) {
      console.log('Teacher not assigned to subject/period:', { classCode, classId, subject, period, teacher: req.user.userId });
      return res.status(403).json({ error: 'Access denied - teacher not assigned to this subject and period' });
    }

    // Check if attendance already exists
    const attendanceDate = new Date(date);
    const existingAttendance = await Attendance.findOne({
      classCode,
      classId,
      subject,
      period,
      date: {
        $gte: new Date(attendanceDate.getFullYear(), attendanceDate.getMonth(), attendanceDate.getDate()),
        $lt: new Date(attendanceDate.getFullYear(), attendanceDate.getMonth(), attendanceDate.getDate() + 1)
      }
    });

    if (existingAttendance) {
      console.log('Attendance already exists for this date, subject, and period');
      return res.status(400).json({ error: 'Attendance already taken for this subject and period on this date' });
    }

    // Prepare attendance record
    const students = [];
    const studentUpdates = [];
    let processedCount = 0;

    for (const record of attendanceData) {
      try {
        if (!mongoose.Types.ObjectId.isValid(record.studentId)) {
          console.log(`Invalid student ID: ${record.studentId}`);
          continue;
        }

        const student = await Student.findById(record.studentId).populate('class');
        if (!student) {
          console.log(`Student not found: ${record.studentId}`);
          continue;
        }

        if (!student.class || student.class.classCode !== classDoc.classCode) {
          console.log(`Student ${student.name} not in correct class. Student classCode: ${student.class ? student.class.classCode : 'undefined'}, Expected: ${classDoc.classCode}`);
          continue;
        }

        students.push({
          student: student._id,
          rollNumber: student.rollNumber,
          name: student.name,
          present: record.present
        });

        // Add attendance record to student
        student.attendance.push({
          subject,
          period,
          date: attendanceDate,
          present: record.present,
          attendanceId: null
        });

        studentUpdates.push(student.save());
        processedCount++;

        console.log(`Processed student: ${student.name} - ${record.present ? 'Present' : 'Absent'}`);
      } catch (studentError) {
        console.error(`Error processing student ${record.studentId}:`, studentError);
      }
    }

    console.log(students.length, 'students processed for attendance');
    console.log('Attendance data:', students);

    if (students.length === 0) {
      console.log('No valid students processed. Attendance data:', attendanceData);
      return res.status(400).json({ error: 'No valid students found to record attendance' });
    }

    // Create attendance record
    const presentCount = students.filter(s => s.present).length;
    const attendance = new Attendance({
      classCode: classDoc.classCode,
      classId: classDoc.classId, // Store classId
      subject,
      period,
      date: attendanceDate,
      teacher: req.user.userId,
      teacherName: req.user.name || 'Unknown',
      students,
      totalStudents: students.length,
      presentCount,
      absentCount: students.length - presentCount
    });

    console.log(`Saving attendance record with ${students.length} students`);

    // Save attendance and update students
    await Promise.all([attendance.save(), ...studentUpdates]);

    // Update attendance ID in student records
    for (const studentRecord of students) {
      try {
        const studentDoc = await Student.findById(studentRecord.student);
        if (studentDoc) {
          const attendanceRecord = studentDoc.attendance.find(
            att => att.subject === subject &&
                   att.period === period &&
                   att.date.toDateString() === attendanceDate.toDateString() &&
                   att.present === studentRecord.present
          );
          if (attendanceRecord) {
            attendanceRecord.attendanceId = attendance._id;
            await studentDoc.save();
          }
        }
      } catch (updateError) {
        console.error(`Error updating attendance ID for student ${studentRecord.student}:`, updateError);
      }
    }

    console.log(`Attendance recorded successfully: ${presentCount}/${students.length} present`);

    res.json({
      message: 'Attendance recorded successfully',
      attendanceId: attendance._id,
      subject,
      period,
      date: attendanceDate,
      classCode,
      classId,
      totalStudents: students.length,
      presentCount,
      absentCount: students.length - presentCount,
      processedStudents: processedCount
    });
  } catch (error) {
    console.error('Take attendance error:', error);
    res.status(500).json({
      error: `Server error while recording attendance: ${process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'}`
    });
  }
});

// Get attendance records for all classes a teacher is associated with
router.get('/my-classes', verifyToken, async (req, res) => {
  try {
    console.log('=== GET MY-CLASSES ATTENDANCE START ===');
    console.log('User:', req.user);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ error: 'Access denied - not a teacher' });
    }

    // Find faculty document and get class IDs
    const faculty = await Faculty.findOne({ user: req.user.userId }).populate('classes');
    if (!faculty || !faculty.classes || faculty.classes.length === 0) {
      console.log('No classes found for teacher:', req.user.userId);
      return res.status(404).json({ error: 'No classes found for this teacher' });
    }

    const classCodes = faculty.classes.map(cls => cls.classCode);

    // Fetch attendance records for all relevant classes
    const attendanceRecords = await Attendance.find({
      classCode: { $in: classCodes },
      teacher: req.user.userId
    })
      .sort({ date: -1, classCode: 1, subject: 1, period: 1 })
      .populate('teacher')
      .populate('students.student');

    console.log(`Found ${attendanceRecords.length} attendance records for teacher`);

    res.json({
      attendanceRecords: attendanceRecords.map(record => ({
        _id: record._id,
        classCode: record.classCode,
        classId: record.classId,
        subject: record.subject,
        period: record.period,
        date: record.date,
        teacherName: record.teacher ? record.teacher.name : null,
        totalStudents: record.totalStudents,
        presentCount: record.presentCount,
        absentCount: record.absentCount,
        students: record.students.map(s => ({
          studentId: s.student._id,
          rollNumber: s.rollNumber,
          name: s.name,
          present: s.present
        }))
      }))
    });
  } catch (error) {
    console.error('Get teacher attendance records error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get attendance records for a class
router.get('/class/:classCode', verifyToken, async (req, res) => {
  try {
    console.log('=== GET CLASS ATTENDANCE START ===');
    console.log('User:', req.user);
    console.log('Params:', req.params);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ error: 'Access denied - not a teacher' });
    }

    const { classCode } = req.params;

    // Verify class exists
    const classDoc = await Class.findOne({ classCode });
    if (!classDoc) {
      console.log('Class not found:', classCode);
      return res.status(404).json({ error: 'Class not found' });
    }

    // Verify teacher is assigned to the class
    const faculty = await Faculty.find({ user: req.user.userId });
    console.log('Faculty:', faculty);
    if (!faculty || !faculty.classes.some(cls => cls.toString() === classDoc._id.toString())) {
      console.log('Teacher not assigned to class:', { classCode, teacher: req.user.userId });
      return res.status(403).json({ error: 'Access denied - teacher not assigned to this class' });
    }

    const attendanceRecords = await Attendance.find({
      classCode,
      teacher: req.user.userId
    })
      .sort({ date: -1, subject: 1, period: 1 })
      .populate('teacher')
      .populate('students.student');

    console.log(`Found ${attendanceRecords.length} attendance records for classCode: ${classCode}`);

    res.json({
      attendanceRecords: attendanceRecords.map(record => ({
        _id: record._id,
        classCode: record.classCode,
        classId: record.classId,
        subject: record.subject,
        period: record.period,
        date: record.date,
        teacherName: record.teacher ? record.teacher.name : null,
        totalStudents: record.totalStudents,
        presentCount: record.presentCount,
        absentCount: record.absentCount,
        students: record.students.map(s => ({
          studentId: s.student._id,
          rollNumber: s.rollNumber,
          name: s.name,
          present: s.present
        }))
      }))
    });
  } catch (error) {
    console.error('Get attendance records error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get attendance for a specific date and subject
router.get('/details/:attendanceId', verifyToken, async (req, res) => {
  try {
    console.log('=== GET ATTENDANCE DETAILS START ===');
    console.log('User:', req.user);
    console.log('Params:', req.params);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ error: 'Access denied - not a teacher' });
    }

    const { attendanceId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(attendanceId)) {
      console.log(`Invalid attendance ID: ${attendanceId}`);
      return res.status(400).json({ error: 'Invalid attendance ID' });
    }

    const attendance = await Attendance.findById(attendanceId)
      .populate('teacher')
      .populate('students.student');

    if (!attendance) {
      console.log('Attendance record not found:', attendanceId);
      return res.status(404).json({ error: 'Attendance record not found' });
    }

    // Verify teacher is assigned to the class
    const classDoc = await Class.findOne({ classCode: attendance.classCode });
    if (!classDoc) {
      console.log('Class not found:', attendance.classCode);
      return res.status(404).json({ error: 'Class not found' });
    }

    const faculty = await Faculty.findOne({ user: req.user.userId });
    if (!faculty || !faculty.classes.some(cls => cls.toString() === classDoc._id.toString())) {
      console.log('Teacher not assigned to class:', { classCode: attendance.classCode, teacher: req.user.userId });
      return res.status(403).json({ error: 'Access denied to this attendance record' });
    }

    res.json({
      attendance: {
        _id: attendance._id,
        classCode: attendance.classCode,
        classId: attendance.classId,
        subject: attendance.subject,
        period: attendance.period,
        date: attendance.date,
        teacherName: attendance.teacher ? attendance.teacher.name : null,
        totalStudents: attendance.totalStudents,
        presentCount: attendance.presentCount,
        absentCount: attendance.absentCount,
        students: attendance.students.map(s => ({
          studentId: s.student._id,
          rollNumber: s.rollNumber,
          name: s.name,
          present: s.present
        }))
      }
    });
  } catch (error) {
    console.error('Get attendance details error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Update attendance record
router.put('/update/:attendanceId', verifyToken, async (req, res) => {
  try {
    console.log('=== UPDATE ATTENDANCE START ===');
    console.log('User:', req.user);
    console.log('Params:', req.params);
    console.log('Request body:', req.body);

    if (req.user.role !== 'faculty') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ error: 'Access denied - not a teacher' });
    }

    const { attendanceId } = req.params;
    const { attendanceData, subject, period } = req.body;

    if (!attendanceData || !Array.isArray(attendanceData) || !subject || !period) {
      console.log('Missing fields:', { attendanceData, subject, period });
      return res.status(400).json({ error: 'Missing or invalid attendanceData, subject, or period' });
    }

    if (!mongoose.Types.ObjectId.isValid(attendanceId)) {
      console.log(`Invalid attendance ID: ${attendanceId}`);
      return res.status(400).json({ error: 'Invalid attendance ID' });
    }

    const attendance = await Attendance.findById(attendanceId);
    if (!attendance) {
      console.log('Attendance record not found:', attendanceId);
      return res.status(404).json({ error: 'Attendance record not found' });
    }

    // Verify teacher is assigned to the class
    const classDoc = await Class.findOne({ classCode: attendance.classCode });
    if (!classDoc) {
      console.log('Class not found:', attendance.classCode);
      return res.status(404).json({ error: 'Class not found' });
    }

    const faculty = await Faculty.findOne({ user: req.user.userId });
    if (!faculty || !faculty.classes.some(cls => cls.toString() === classDoc._id.toString())) {
      console.log('Teacher not assigned to class:', { classCode: attendance.classCode, teacher: req.user.userId });
      return res.status(403).json({ error: 'Access denied - teacher not assigned to this class' });
    }

    // Verify teacher is assigned to the subject and period
    if (!classDoc.subjects.some(s => s.name === subject && s.teacher.toString() === req.user.userId && s.period === period)) {
      console.log('Teacher not assigned to subject/period:', { classCode: attendance.classCode, subject, period, teacher: req.user.userId });
      return res.status(403).json({ error: 'Access denied - teacher not assigned to this subject and period' });
    }

    // Update attendance record
    attendance.students = attendanceData.map(record => ({
      student: record.studentId,
      rollNumber: record.rollNumber,
      name: record.name,
      present: record.present
    }));
    attendance.totalStudents = attendanceData.length;
    attendance.presentCount = attendanceData.filter(r => r.present).length;
    attendance.absentCount = attendanceData.length - attendance.presentCount;

    await attendance.save();

    // Update student records
    const studentUpdates = [];
    for (const record of attendanceData) {
      if (!mongoose.Types.ObjectId.isValid(record.studentId)) {
        console.log(`Invalid student ID in update: ${record.studentId}`);
        continue;
      }
      const student = await Student.findById(record.studentId);
      if (student) {
        const attendanceRecord = student.attendance.find(
          att => att.attendanceId && att.attendanceId.toString() === attendanceId
        );
        if (attendanceRecord) {
          attendanceRecord.present = record.present;
          studentUpdates.push(student.save());
        }
      }
    }

    await Promise.all(studentUpdates);

    console.log('Attendance updated successfully:', { attendanceId, subject, period });

    res.json({
      message: 'Attendance updated successfully',
      attendance: {
        _id: attendance._id,
        classCode: attendance.classCode,
        classId: attendance.classId,
        subject: attendance.subject,
        period: attendance.period,
        date: attendance.date,
        teacherName: attendance.teacher ? attendance.teacher.name : null,
        totalStudents: attendance.totalStudents,
        presentCount: attendance.presentCount,
        absentCount: attendance.absentCount,
        students: attendance.students.map(s => ({
          studentId: s.student._id,
          rollNumber: s.rollNumber,
          name: s.name,
          present: s.present
        }))
      }
    });
  } catch (error) {
    console.error('Update attendance error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get student's attendance summary
router.get('/student/summary', verifyToken, async (req, res) => {
  try {
    console.log('=== GET STUDENT ATTENDANCE SUMMARY START ===');
    console.log('User:', req.user);

    if (req.user.role !== 'student') {
      console.log('Access denied - role:', req.user.role);
      return res.status(403).json({ error: 'Access denied - not a student' });
    }

    const student = await Student.findById(req.user.userId);
    if (!student) {
      console.log('Student not found:', req.user.userId);
      return res.status(404).json({ error: 'Student not found' });
    }

    // Get class info for working days
    const classDoc = await Class.findOne({ classCode: student.classCode });
    const workingDays = classDoc?.workingDays || 100;

    // Group attendance by subject and period
    const subjectAttendance = {};
    const absentDates = [];

    student.attendance.forEach(record => {
      const key = `${record.subject}:${record.period}`;
      if (!subjectAttendance[key]) {
        subjectAttendance[key] = {
          subject: record.subject,
          period: record.period,
          total: 0,
          present: 0,
          absent: 0,
          percentage: 0
        };
      }

      subjectAttendance[key].total++;
      if (record.present) {
        subjectAttendance[key].present++;
      } else {
        subjectAttendance[key].absent++;
        absentDates.push({
          subject: record.subject,
          period: record.period,
          date: record.date,
          formattedDate: record.date.toLocaleDateString('en-GB')
        });
      }
    });

    // Calculate percentages
    Object.keys(subjectAttendance).forEach(key => {
      const data = subjectAttendance[key];
      data.percentage = Math.round((data.present / workingDays) * 100);
    });

    // Overall attendance
    const totalPresent = student.attendance.filter(att => att.present).length;
    const overallPercentage = Math.round((totalPresent / workingDays) * 100);

    console.log('Student attendance summary:', { overallPercentage, totalPresent, workingDays });

    res.json({
      overallPercentage,
      totalPresent,
      workingDays,
      subjectAttendance: Object.values(subjectAttendance),
      absentDates: absentDates.sort((a, b) => new Date(b.date) - new Date(a.date))
    });
  } catch (error) {
    console.error('Get student attendance summary error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;